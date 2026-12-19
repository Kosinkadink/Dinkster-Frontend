import { defaultTokens, type Scene } from '@dinkster/canvas'
import { nodeAdjacency, type GraphDef } from '@dinkster/core'

/** Each connected section has its own columns, sized to the measured bodies. */
export function organizedPositions(graph: GraphDef, scene: Scene, mode: 'clear' | 'compact' = 'clear'): Record<string, { x: number; y: number }> {
  const nodes = new Map(scene.nodes.filter((node) => node.source === undefined).map((node) => [node.id, node]))
  const { forward, reverse } = nodeAdjacency(graph)
  // Work back from sinks so a short branch sits next to its consumer, in socket order.
  const remaining = new Map([...forward].map(([id, consumers]) => [id, consumers.size]))
  const inputOrder = new Map<string, Map<string, number>>()
  const outgoing = new Map<string, { target: string; start: number; end: number }[]>()
  for (const { from, to, y1, y2, source } of scene.links) {
    if (source || from.kind !== 'port' || to.kind !== 'port') continue
    const a = nodes.get(from.node), b = nodes.get(to.node)
    if (!a || !b) continue
    if (mode === 'clear') {
      const links = outgoing.get(from.node) ?? []
      links.push({ target: to.node, start: y1 - a.y, end: y2 - b.y })
      outgoing.set(from.node, links)
    }
    const order = inputOrder.get(to.node) ?? new Map<string, number>()
    order.set(from.node, Math.min(order.get(from.node) ?? Infinity, y2))
    inputOrder.set(to.node, order)
  }
  const rank = new Map<string, number>()
  const positions: Record<string, { x: number; y: number }> = Object.create(null)
  const gap = defaultTokens.padX * 6
  let top = 0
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
    const shift = top - visible.reduce((min, id) => Math.min(min, positions[id]!.y), 0)
    for (const id of visible) {
      positions[id]!.y += shift
      top = Math.max(top, positions[id]!.y + nodes.get(id)!.layout.height + gap * 2)
    }
  }
  return positions
}
