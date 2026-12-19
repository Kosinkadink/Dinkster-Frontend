import { defaultTokens, groupItemGeometry, type Scene, type SceneLinkEnd } from '@dinkster/canvas'
import { enclosingGroupBounds, initialGroupMembership, nodeAdjacency, type GroupItemGeometry, type WorkflowDocument } from '@dinkster/core'
import { organizeUnits } from './organize.js'

export type ArrangeAction = 'left' | 'right' | 'top' | 'bottom' | 'centerX' | 'centerY' | 'horizontal' | 'vertical' | 'tidy' | 'clear' | 'compact'
type Vec2 = { x: number; y: number }
type Box = Vec2 & { width: number; height: number }
type Unit = { key: string; box: GroupItemGeometry; items: GroupItemGeometry[]; selected: boolean; fixed: boolean }

function extent(boxes: Box[]): Box {
  let x = Infinity, y = Infinity, right = -Infinity, bottom = -Infinity
  for (const b of boxes) {
    x = Math.min(x, b.x)
    y = Math.min(y, b.y)
    right = Math.max(right, b.x + b.width)
    bottom = Math.max(bottom, b.y + b.height)
  }
  return { x, y, width: right - x, height: bottom - y }
}

function localPositions(units: Unit[], action: ArrangeAction, gap: number) {
  const bounds = extent(units.map((u) => u.box))
  const positions = new Map<Unit, Vec2>()
  if (action === 'tidy') {
    // Keep the selection's reading order and aspect ratio as the spacing changes.
    const columns = Math.min(units.length, Math.max(1, Math.round(Math.sqrt(units.length * bounds.width / bounds.height))))
    units.sort((a, b) => a.box.y - b.box.y || a.box.x - b.box.x)
    let y = bounds.y
    for (let i = 0; i < units.length; i += columns) {
      const row = units.slice(i, i + columns).sort((a, b) => a.box.x - b.box.x)
      let x = bounds.x, height = 0
      for (const unit of row) {
        positions.set(unit, { x, y })
        height = Math.max(height, unit.box.height)
        x += unit.box.width + gap
      }
      y += height + gap
    }
  } else if (action === 'horizontal' || action === 'vertical') {
    const axis = action === 'horizontal' ? 'x' : 'y'
    const size = action === 'horizontal' ? 'width' : 'height'
    units.sort((a, b) => a.box[axis] - b.box[axis])
    const space = (bounds[size] - units.reduce((sum, u) => sum + u.box[size], 0)) / (units.length - 1)
    let cursor = bounds[axis]
    for (const unit of units) {
      positions.set(unit, { x: unit.box.x, y: unit.box.y, [axis]: cursor })
      cursor += unit.box[size] + Math.max(0, space)
    }
  } else {
    for (const u of units) {
      let { x, y } = u.box
      if (action === 'left') x = bounds.x
      if (action === 'right') x = bounds.x + bounds.width - u.box.width
      if (action === 'top') y = bounds.y
      if (action === 'bottom') y = bounds.y + bounds.height - u.box.height
      if (action === 'centerX') x = bounds.x + (bounds.width - u.box.width) / 2
      if (action === 'centerY') y = bounds.y + (bounds.height - u.box.height) / 2
      positions.set(u, { x, y })
    }
  }
  return positions
}

const translated = (point: Vec2, delta: Vec2) => ({ x: point.x + delta.x, y: point.y + delta.y })

/** A chain or fork belongs to the selection only if every terminal belongs to it. */
function projectBends(scene: Scene, deltas: Map<string, Vec2>, boundary: Map<string, Vec2>, reroutes: Map<string, Vec2>) {
  type Terminal = Vec2 & { delta: Vec2 | undefined; start: boolean }
  const adjacent = new Map<string, (string | Terminal)[]>()
  const connect = (point: SceneLinkEnd, other: SceneLinkEnd, x: number, y: number, start: boolean) => {
    if (point.kind !== 'reroute') return
    const edges = adjacent.get(point.reroute) ?? []
    if (other.kind === 'reroute') edges.push(other.reroute)
    else edges.push({ x, y, start, delta: other.kind === 'boundary' ? boundary.get(other.side) : deltas.get(other.node) })
    adjacent.set(point.reroute, edges)
  }
  for (const link of scene.links) {
    if (link.source) continue
    connect(link.from, link.to, link.x2, link.y2, false)
    connect(link.to, link.from, link.x1, link.y1, true)
  }
  const points = new Map(scene.reroutes.filter((p) => !p.source && !p.occurrenceOwner).map((p) => [p.id, p]))
  const seen = new Set<string>()
  for (const first of adjacent.keys()) {
    if (seen.has(first)) continue
    const chain = new Set([first]), ends: Terminal[] = []
    for (const id of chain) {
      seen.add(id)
      for (const edge of adjacent.get(id) ?? []) {
        if (typeof edge === 'string') chain.add(edge)
        else ends.push(edge)
      }
    }
    if (ends.some((e) => !e.delta)) {
      for (const id of chain) reroutes.delete(id)
      continue
    }
    const starts = ends.filter((e) => e.start), sinks = ends.filter((e) => !e.start)
    if (!starts.length || !sinks.length) continue
    const average = (list: Terminal[]) => {
      let x = 0, y = 0, dx = 0, dy = 0
      for (const e of list) {
        x += e.x; y += e.y; dx += e.delta!.x; dy += e.delta!.y
      }
      return { x: x / list.length, y: y / list.length, dx: dx / list.length, dy: dy / list.length }
    }
    const a = average(starts), b = average(sinks)
    const vx = b.x - a.x, vy = b.y - a.y, length2 = vx * vx + vy * vy
    for (const id of chain) {
      const point = points.get(id)
      if (!point) continue
      const t = length2 === 0 ? 0.5 : Math.max(0, Math.min(1, ((point.x - a.x) * vx + (point.y - a.y) * vy) / length2))
      const delta = { x: a.dx + t * (b.dx - a.dx), y: a.dy + t * (b.dy - a.dy) }
      if (delta.x || delta.y) reroutes.set(id, translated(point, delta))
      else reroutes.delete(id)
    }
  }
  return adjacent
}

/** Use the unprojected scene (getScene(true)) so folded members keep their offsets on reopen. */
export function arrangement(doc: WorkflowDocument, scene: Scene, nodes: ReadonlySet<string>, groups: ReadonlySet<string>) {
  const view = doc.view.graphs[scene.graphId], graph = doc.graphs[scene.graphId]!
  const geometry = groupItemGeometry({ ...scene, nodes: scene.nodes.filter((n) => !n.source),
    groups: scene.groups.filter((g) => !g.source), reroutes: scene.reroutes.filter((p) => !p.source && !p.occurrenceOwner) })
  const membership = scene.groupMembership ?? view?.groupMembership ?? initialGroupMembership(geometry)
  const frames = new Map(geometry.filter((b) => b.kind === 'groups').map((b) => [b.id, b]))
  const rigid = new Set(scene.groups.filter((g) => g.folded || groups.has(g.id)).map((g) => g.id))
  const children = new Map<string, GroupItemGeometry[]>(), open = new Map<string, number>()
  const carriedWalls = new Set<string>()
  const units = new Map<GroupItemGeometry, Unit>()
  const notes = new Set(scene.nodes.filter((n) => n.virtual || n.node.virtual).map((n) => n.id))
  for (const item of geometry) {
    let parent = membership[item.kind][item.id]
    if (parent !== undefined) {
      const items = children.get(parent) ?? []
      items.push(item)
      children.set(parent, items)
    }
    let box = item, depth = 0
    while (parent !== undefined && depth++ < frames.size) {
      if (rigid.has(parent)) box = frames.get(parent) ?? box
      parent = membership.groups[parent]
    }
    if (box.kind !== 'nodes' && !(box.kind === 'groups' && rigid.has(box.id))) {
      if (item.kind === 'groups') open.set(item.id, depth)
      continue
    }
    if (item.kind === 'boundary') carriedWalls.add(item.id)
    const unit = units.get(box) ?? { key: `${box.kind}:${box.id}`, box, items: [], selected: false, fixed: false }
    unit.items.push(item)
    if (item.kind === 'nodes') {
      unit.fixed ||= !!view?.nodes[item.id]?.pinned
      unit.selected ||= nodes.has(item.id)
    } else if (item.kind === 'groups') unit.selected ||= groups.has(item.id)
    units.set(box, unit)
  }
  const selected = [...units.values()].filter((u) => u.selected && !u.fixed)
  const insideOut = [...open.keys()].sort((a, b) => open.get(b)! - open.get(a)!)
  function plan(action: ArrangeAction, gap = defaultTokens.padX * 4) {
    const result = { nodes: new Map<string, Vec2>(), groups: new Map<string, Box>(), reroutes: new Map<string, Vec2>(), boundary: new Map<string, Vec2>() }
    const whole = action === 'clear' || action === 'compact'
    const packed = new Map<Unit, Map<Unit, Vec2>>()
    const stationary = (u: Unit) => u.fixed || (whole && !u.selected && u.box.kind === 'nodes' && notes.has(u.box.id))
    let positions: Map<Unit, Vec2>
    if (whole) {
      const movable = new Map([...units].filter(([, u]) => !stationary(u)))
      if (!movable.size) return result
      const adjacency = nodeAdjacency(graph)
      const socketShift = new Map<string, number>()
      const place = (parts: Unit[], inFrame: boolean) => {
        const measured = new Map(parts.map((u) => [u.key, { y: u.box.y, layout: u.box }]))
        const owners = new Map<string, string>()
        const ranked = inFrame ? parts : [...parts, ...[...units.values()].filter(stationary)]
        for (const unit of ranked) for (const item of unit.items) if (item.kind === 'nodes') owners.set(item.id, unit.key)
        const rowWidth = inFrame ? Math.sqrt(parts.reduce((area, { box }) => area + (box.width + gap) * (box.height + gap), 0)) : 0
        const layout = organizeUnits(adjacency, scene, action, measured, (id) => owners.get(id), socketShift, rowWidth)
        return new Map(parts.map((unit) => [unit, layout[unit.key]!]))
      }
      // Reserve the entire padded frame before ranking its external connections.
      // A pin, detached note or boundary keeps its original coordinate system.
      for (const id of insideOut) {
        const items = children.get(id)?.filter((item) => item.kind !== 'reroutes')
        if (!items?.length || !items.every((item) => movable.has(item))) continue
        const parts = items.map((item) => movable.get(item)!)
        for (const item of items) movable.delete(item)
        const local = place(parts, true)
        const bounds = enclosingGroupBounds(extent(parts.map((u) => ({ ...u.box, ...local.get(u)! }))))
        const frame = frames.get(id)!
        const unit = { key: `groups:${id}`, box: { ...frame, ...bounds }, items: parts.flatMap((u) => u.items), selected: false, fixed: false }
        for (const [part, point] of local) {
          for (const item of part.items) if (item.kind === 'nodes') {
            socketShift.set(item.id, (socketShift.get(item.id) ?? 0) + point.y - part.box.y)
          }
          local.set(part, { x: point.x - bounds.x, y: point.y - bounds.y })
        }
        packed.set(unit, local)
        movable.set(frame, unit)
      }
      positions = place([...movable.values()], false)
    } else {
      if (selected.length < (action === 'horizontal' || action === 'vertical' ? 3 : 2)) return result
      positions = localPositions([...selected], action, gap)
    }
    // Keep the layout intact if it would land on a fixed panel, pin or detached note.
    const obstacles: Box[] = scene.boundaryNodes.filter((p) => !whole && !carriedWalls.has(p.side))
      .map((p) => ({ x: p.x, y: p.y, width: p.layout.width, height: p.layout.height }))
    for (const unit of units.values()) {
      if (stationary(unit)) obstacles.push(unit.box)
      else if (!positions.has(unit)) for (const item of unit.items) if (item.kind === 'boundary') obstacles.push(item)
    }
    // Sort forbidden translations, not obstacles: moving one row clear of a pin can
    // bring another row into the same pin or one higher up the canvas.
    const forbidden: { start: number; end: number }[] = []
    for (const obstacle of obstacles) {
      for (const [unit, point] of positions) {
        if (point.x >= obstacle.x + obstacle.width || point.x + unit.box.width <= obstacle.x) continue
        const end = obstacle.y + obstacle.height - point.y
        if (end > 0) forbidden.push({ start: obstacle.y - point.y - unit.box.height, end })
      }
    }
    let shift = 0
    for (const { start, end } of forbidden.sort((a, b) => a.start - b.start)) {
      if (start >= shift) break
      if (end > shift) shift = end + defaultTokens.padX * 3
    }
    const deltas = new Map<string, Vec2>(), walls = new Map<string, Vec2>()
    for (const [unit, position] of positions) {
      const parts = packed.get(unit)
      if (parts) {
        result.groups.set(unit.box.id, { x: position.x, y: position.y + shift, width: unit.box.width, height: unit.box.height })
        for (const [part, point] of parts) positions.set(part, translated(point, position))
        continue
      }
      const delta = { x: position.x - unit.box.x, y: position.y + shift - unit.box.y }
      for (const item of unit.items) {
        if (item.kind === 'nodes') deltas.set(item.id, delta)
        if (item.kind === 'boundary') walls.set(item.id, delta)
        if (!delta.x && !delta.y) continue
        const point = translated(item, delta)
        if (item.kind === 'groups') result.groups.set(item.id, { ...point, width: item.width, height: item.height })
        else result[item.kind].set(item.id, point)
      }
    }
    const moved = (item: GroupItemGeometry) => ({ ...item, ...result[item.kind].get(item.id) })
    if (whole && scene.boundaryNodes.length) {
      const content = extent(geometry.filter((b) => b.kind === 'nodes' || (b.kind === 'groups' && rigid.has(b.id))).map(moved))
      for (const panel of scene.boundaryNodes) {
        if (carriedWalls.has(panel.side)) continue
        const margin = defaultTokens.padX * 6
        const x = panel.side === 'inputs' ? content.x - panel.layout.width - margin : content.x + content.width + margin
        walls.set(panel.side, { x: x - panel.x, y: 0 })
        if (x !== panel.x) result.boundary.set(panel.side, { x, y: panel.y })
      }
    }
    const wired = scene.reroutes.length ? projectBends(scene, deltas, walls, result.reroutes) : undefined
    // Fit from the inside out. Unchanged branches and rigid descendants retain authored bounds.
    for (const id of insideOut) {
      const items = children.get(id)
      const reserved = result.groups.get(id)
      if (!items || (!reserved && !items.some((b) => result[b.kind].has(b.id)))) continue
      // A crossing bend can project outside its frame. Use the same gutter as
      // unwired dots rather than stretching a reserved frame across neighbors.
      const loose: GroupItemGeometry[] = [], content: Box[] = []
      for (const item of items) {
        if (whole && item.kind === 'reroutes' && (reserved || !wired?.has(item.id))) loose.push(item)
        else content.push(moved(item))
      }
      const bounds = extent(content), frame = reserved ?? enclosingGroupBounds(bounds)
      const gutter = loose.filter((dot) => {
        const p = moved(dot)
        return !wired?.has(dot.id) || p.x <= frame.x || p.x >= frame.x + frame.width || p.y < bounds.y || p.y >= frame.y + frame.height
      })
      gutter.sort((a, b) => a.y - b.y || a.x - b.x).forEach((dot, i) => {
        result.reroutes.set(dot.id, { x: (bounds.x + frame.x) / 2, y: bounds.y + bounds.height * (i + 1) / (gutter.length + 1) })
      })
      result.groups.set(id, frame)
    }
    return result
  }
  return { count: selected.length, plan }
}
