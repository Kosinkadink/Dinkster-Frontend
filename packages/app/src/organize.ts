import { defaultTokens, type Scene } from '@dinkster/canvas'
import { nodeAdjacency, type GraphDef } from '@dinkster/core'

/** Each connected section has its own columns, sized to the measured bodies. */
export function organizedPositions(graph: GraphDef, scene: Scene, mode: 'clear' | 'compact' = 'clear'): Record<string, { x: number; y: number }> {
  const nodes = new Map(scene.nodes.filter((node) => node.source === undefined).map((node) => [node.id, node]))
  return organizeUnits(nodeAdjacency(graph), scene, mode, nodes, (id) => id)
}

/** Contract rigid regions before ranking so their external wires still determine columns. */
export function organizeUnits(adjacency: ReturnType<typeof nodeAdjacency>, scene: Scene, mode: 'clear' | 'compact',
  nodes: ReadonlyMap<string, { y: number; layout: { width: number; height: number } }>,
  owner: (id: string) => string | undefined,
  socketShift?: ReadonlyMap<string, number>,
  rowWidth = 0,
) {
  const forward = new Map<string, Set<string>>(), reverse = new Map<string, Set<string>>()
  for (const id of adjacency.forward.keys()) {
    const unit = owner(id)
    if (unit !== undefined && !forward.has(unit)) forward.set(unit, new Set())
  }
  for (const id of nodes.keys()) if (!forward.has(id)) forward.set(id, new Set())
  for (const id of forward.keys()) reverse.set(id, new Set())
  for (const [id, targets] of adjacency.forward) {
    const a = owner(id)
    if (a === undefined) continue
    for (const target of targets) {
      const b = owner(target)
      if (b === undefined || a === b) continue
      forward.get(a)!.add(b)
      reverse.get(b)!.add(a)
    }
  }
  // Work back from sinks so a short branch sits next to its consumer, in socket order.
  const remaining = new Map([...forward].map(([id, consumers]) => [id, consumers.size]))
  const inputOrder = new Map<string, Map<string, number>>()
  const outgoing = new Map<string, { target: string; start: number; end: number }[]>()
  for (const { from, to, y1, y2, source } of scene.links) {
    if (source || from.kind !== 'port' || to.kind !== 'port') continue
    const start = owner(from.node), end = owner(to.node)
    if (start === undefined || end === undefined || start === end) continue
    const a = nodes.get(start), b = nodes.get(end)
    if (!a || !b) continue
    const input = y2 + (socketShift?.get(to.node) ?? 0)
    if (mode === 'clear') {
      const links = outgoing.get(start) ?? []
      links.push({ target: end, start: y1 + (socketShift?.get(from.node) ?? 0) - a.y, end: input - b.y })
      outgoing.set(start, links)
    }
    const order = inputOrder.get(end) ?? new Map<string, number>()
    order.set(start, Math.min(order.get(start) ?? Infinity, input))
    inputOrder.set(end, order)
  }
  const rank = new Map<string, number>()
  const positions: Record<string, { x: number; y: number }> = Object.create(null)
  const gap = defaultTokens.padX * 6
  let top = 0, leftEdge = 0, bottom = 0
  const seen = new Set<string>()
  for (const start of forward.keys()) {
    if (seen.has(start)) continue
    const section = [start]
    seen.add(start)
    for (const id of section) {
      for (const other of [...forward.get(id)!, ...reverse.get(id)!]) {
        if (seen.has(other)) continue
        seen.add(other)
        section.push(other)
      }
    }
    const ready = section.filter((id) => remaining.get(id) === 0)
    const upper = new Set(mode === 'clear' ? ready.slice(0, Math.floor(ready.length / 2)) : [])
    const columns: string[][] = []
    // If a cycle stalls the queue, break it deterministically and keep its downstream wiring.
    let fallback = 0
    const placed = new Set<string>()
    for (let i = 0; i < section.length; i++) {
      if (i === ready.length) {
        while (placed.has(section[fallback]!)) fallback++
        ready.push(section[fallback]!)
      }
      const id = ready[i]!
      placed.add(id)
      const column = rank.get(id) ?? 0
      const members = columns[column] ??= []
      if (nodes.has(id)) members.push(id)
      const order = inputOrder.get(id)
      const sources = [...reverse.get(id)!]
      if (order) sources.sort((a, b) => (order.get(a) ?? Infinity) - (order.get(b) ?? Infinity))
      for (const next of sources) {
        if (placed.has(next)) continue
        rank.set(next, Math.max(rank.get(next) ?? 0, column + 1))
        const count = remaining.get(next)! - 1
        remaining.set(next, count)
        if (count === 0) {
          if ([...forward.get(next)!].every((target) => upper.has(target))) upper.add(next)
          ready.push(next)
        }
      }
    }
    const offsets = columns.map(() => ({ above: 0, below: 0 }))
    const offset = (id: string) => {
      const column = offsets[rank.get(id) ?? 0]!
      return upper.has(id) ? column.above : column.below
    }
    let x = 0
    for (let column = columns.length - 1; column >= 0; column--) {
      const ids = columns[column]!
      const width = ids.reduce((w, id) => Math.max(w, nodes.get(id)!.layout.width), 0)
      let above = gap / 4, below = gap / 4
      for (const id of ids) {
        const size = nodes.get(id)!.layout
        const y = upper.has(id) ? above : below
        positions[id] = { x: x + width - size.width, y }
        if (upper.has(id)) above = y + size.height + gap / 2
        else below = y + size.height + gap / 2
      }
      for (const id of ids) if (upper.has(id)) positions[id]!.y -= above - gap / 4
      if (mode === 'compact') offsets[column]!.below = -Math.round(below / 2)
      x += width + (mode === 'compact' ? gap : gap * 2)
    }
    // Keep the strip between end sockets clear, pushing branches away from
    // the shared trunk. Outer spans set the limits for the inner spans.
    const spans = section.flatMap((id) => (outgoing.get(id) ?? []).flatMap(({ target, start, end }) => {
      const left = rank.get(id) ?? 0, right = rank.get(target) ?? 0
      if (left <= right + 1 || !placed.has(target)) return []
      return [{ left, right, id, target, start, end }]
    }))
    spans.sort((a, b) => (b.left - b.right) - (a.left - a.right))
    for (const { left, right, id, target, start, end } of spans) {
      const a = positions[id]!.y + offset(id) + start, b = positions[target]!.y + offset(target) + end
      for (let i = right + 1; i < left; i++) {
        const column = offsets[i]!
        column.above = Math.min(column.above, Math.min(a, b) - gap / 4)
        column.below = Math.max(column.below, Math.max(a, b) + gap / 4)
      }
    }
    const visible = columns.flat()
    for (const id of visible) positions[id]!.y += offset(id)
    // Independent sections inside a region share rows instead of forming a tall strip.
    if (leftEdge && leftEdge + x > rowWidth) {
      leftEdge = 0
      top = bottom
    }
    const shift = top - visible.reduce((min, id) => Math.min(min, positions[id]!.y), 0)
    for (const id of visible) {
      positions[id]!.x += leftEdge
      positions[id]!.y += shift
      // Leave a full gutter between rows for media controls measured on reopen.
      bottom = Math.max(bottom, positions[id]!.y + nodes.get(id)!.layout.height + (rowWidth ? gap : gap * 2))
    }
    leftEdge += x
  }
  return positions
}
