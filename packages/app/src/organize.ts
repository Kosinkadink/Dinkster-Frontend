import { defaultTokens, type Scene } from '@dinkster/canvas'
import { nodeAdjacency, type GraphDef } from '@dinkster/core'

/** Each connected section has its own columns, sized to the measured bodies. */
export function organizedPositions(graph: GraphDef, scene: Scene): Record<string, { x: number; y: number }> {
  const sizes = new Map(scene.nodes.filter((node) => node.source === undefined).map((node) => [node.id, node.layout]))
  const { forward, reverse } = nodeAdjacency(graph)
  // Work back from sinks so a short branch sits next to its consumer, in socket order.
  const remaining = new Map([...forward].map(([id, consumers]) => [id, consumers.size]))
  const inputOrder = new Map<string, Map<string, number>>()
  for (const { from, to, y2 } of scene.links) {
    if (from.kind !== 'port' || to.kind !== 'port') continue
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
      if (sizes.has(id)) members.push(id)
      const order = inputOrder.get(id)
      const sources = [...reverse.get(id)!]
      if (order) sources.sort((a, b) => (order.get(a) ?? Infinity) - (order.get(b) ?? Infinity))
      for (const next of sources) {
        if (placed.has(next)) continue
        rank.set(next, Math.max(rank.get(next) ?? 0, column + 1))
        const count = remaining.get(next)! - 1
        remaining.set(next, count)
        if (count === 0) ready.push(next)
      }
    }
    const heights = columns.map((ids) => ids.reduce((sum, id) => sum + sizes.get(id)!.height + gap, 0))
    const height = heights.reduce((max, value) => Math.max(max, value), 0)
    let x = 0
    for (let column = columns.length - 1; column >= 0; column--) {
      let y = top + Math.round((height - heights[column]!) / 2)
      let width = 0
      for (const id of columns[column]!) {
        positions[id] = { x, y }
        const size = sizes.get(id)!
        y += size.height + gap
        width = Math.max(width, size.width)
      }
      x += width + gap * 2
    }
    top += height + gap
  }
  return positions
}
