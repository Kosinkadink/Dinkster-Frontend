import { boundaryItems, type GraphDef } from '../format/document.js'
import { isPortEndpoint, isRerouteRef, type LinkEndpoint } from '../ids.js'
import type { NodeSchema } from '../schema/model.js'
import type { RepeatReplacementRule } from './import-model.js'

export interface RepeatPair {
  readonly rule: RepeatReplacementRule
  readonly open: string
  readonly close: string
  readonly nodes: readonly string[]
  readonly reroutes: readonly string[]
}

export interface RepeatTopologyRefusal {
  readonly reason: 'unmatched' | 'ambiguous' | 'crossing' | 'escape' | 'cycle'
  readonly nodes: readonly string[]
}

export interface RepeatTopology {
  /** Inner loops precede the loops containing them. */
  readonly pairs: readonly RepeatPair[]
  readonly refusals: readonly RepeatTopologyRefusal[]
}

type Edges = ReadonlyMap<string, ReadonlySet<string>>
const nodeKey = (id: string): string => `n:${id}`
const routeKey = (id: string): string => `r:${id}`
const endpointKey = (endpoint: LinkEndpoint): string =>
  isRerouteRef(endpoint) ? routeKey(endpoint.reroute) : nodeKey(endpoint.node)

function walk(starts: Iterable<string>, edges: Edges, stops: ReadonlySet<string> = new Set()): Set<string> {
  const found = new Set<string>()
  const pending = [...starts]
  while (pending.length > 0) {
    const id = pending.pop()!
    if (found.has(id)) continue
    found.add(id)
    if (!stops.has(id)) pending.push(...(edges.get(id) ?? []))
  }
  return found
}

function hasCycle(scope: ReadonlySet<string>, children: Edges, parents: Edges): boolean {
  const counts = new Map(
    [...scope].map((id) => [id, [...(parents.get(id) ?? [])].filter((parent) => scope.has(parent)).length]),
  )
  const pending = [...scope].filter((id) => counts.get(id) === 0)
  let visited = 0
  while (pending.length > 0) {
    const id = pending.pop()!
    visited++
    for (const child of children.get(id) ?? []) {
      if (!scope.has(child)) continue
      const count = counts.get(child)! - 1
      counts.set(child, count)
      if (count === 0) pending.push(child)
    }
  }
  return visited !== scope.size
}

/**
 * Discover source loops before any one-node translation changes their topology.
 * Native loops use the source's closest-available-start rule, not node order or
 * positions. Explicit flow links still take precedence for packs declaring them.
 */
export function findRepeatPairs(
  graph: GraphDef,
  rules: readonly RepeatReplacementRule[],
  resolve: (type: string) => NodeSchema | undefined,
): RepeatTopology {
  const children = new Map<string, Set<string>>()
  const parents = new Map<string, Set<string>>()
  const addEdge = (from: LinkEndpoint, to: LinkEndpoint): void => {
    const a = endpointKey(from),
      b = endpointKey(to)
    if (!children.has(a)) children.set(a, new Set())
    if (!parents.has(b)) parents.set(b, new Set())
    children.get(a)!.add(b)
    parents.get(b)!.add(a)
  }
  const drivers = new Map<string, LinkEndpoint[]>()
  for (const link of Object.values(graph.links)) {
    addEdge(link.from, link.to)
    if (isRerouteRef(link.to)) {
      const key = routeKey(link.to.reroute)
      drivers.set(key, [...(drivers.get(key) ?? []), link.from])
    }
  }
  for (const net of Object.values(graph.nets)) for (const sink of net.sinks) addEdge(net.source, sink)

  const starts = new Set(
    Object.values(graph.nodes)
      .filter((node) => rules.some((rule) => rule.open === node.type))
      .map((node) => nodeKey(node.id)),
  )
  const ends = new Set(
    Object.values(graph.nodes)
      .filter((node) => rules.some((rule) => rule.from === node.type))
      .map((node) => nodeKey(node.id)),
  )
  const remainingStarts = new Set(starts),
    remainingEnds = new Set(ends)
  const terminalOutputs = new Set(
    Object.values(graph.nodes)
      .filter((node) => resolve(node.type)?.isOutputNode && !children.get(nodeKey(node.id))?.size)
      .map((node) => nodeKey(node.id)),
  )
  for (const item of boundaryItems(graph.boundary, 'outputs')) {
    if (item.binds.kind !== 'unbound')
      terminalOutputs.add(
        item.binds.viaReroute === undefined ? nodeKey(item.binds.node) : routeKey(item.binds.viaReroute),
      )
  }
  const descendants = new Map([...starts].map((start) => [start, walk(children.get(start) ?? [], children)]))
  const endParents = new Map([...ends].map((end) => [end, walk(parents.get(end) ?? [], parents, ends)]))
  const refusals: RepeatTopologyRefusal[] = []
  const unsafe = new Set<string>()
  const refuse = (reason: RepeatTopologyRefusal['reason'], scope: Iterable<string>): void => {
    const vertices = [...scope]
    vertices.forEach((id) => unsafe.add(id))
    refusals.push({
      reason,
      nodes: vertices
        .filter((id) => id.startsWith('n:'))
        .map((id) => id.slice(2))
        .sort(),
    })
  }
  const discovered: Array<{ pair: RepeatPair; scope: Set<string> }> = []

  const flowSource = (close: string, input: string): LinkEndpoint | undefined => {
    const incoming = [
      ...Object.values(graph.links)
        .filter((link) => isPortEndpoint(link.to) && link.to.node === close && link.to.port === input)
        .map((link) => link.from),
      ...Object.values(graph.nets)
        .filter((net) => net.sinks.some((sink) => sink.node === close && sink.port === input))
        .map((net) => net.source),
    ]
    if (incoming.length !== 1) return undefined
    let source = incoming[0]!
    const visited = new Set<string>()
    while (isRerouteRef(source)) {
      const key = routeKey(source.reroute)
      const feeds = drivers.get(key) ?? []
      if (visited.has(key) || feeds.length !== 1) return undefined
      visited.add(key)
      source = feeds[0]!
    }
    return source
  }

  while (remainingEnds.size > 0) {
    const end = [...remainingEnds]
      .sort()
      .find((id) => ![...(endParents.get(id) ?? [])].some((parent) => remainingEnds.has(parent)))
    if (end === undefined) {
      refuse('cycle', walk(remainingEnds, parents, starts))
      remainingEnds.clear()
      break
    }
    const close = end.slice(2)
    const candidates = new Set(
      [...walk(parents.get(end) ?? [], parents, remainingStarts)].filter((id) => remainingStarts.has(id)),
    )
    const closest = [...candidates].filter((candidate) =>
      [...candidates].every((other) => other === candidate || descendants.get(other)?.has(candidate)),
    )
    const matches = rules
      .filter((rule) => rule.from === graph.nodes[close]!.type)
      .flatMap((rule) => {
        if (rule.pairing.kind === 'dataflow')
          return closest.length === 1 && graph.nodes[closest[0]!.slice(2)]?.type === rule.open
            ? [{ rule, start: closest[0]! }]
            : []
        const source = flowSource(close, rule.pairing.input)
        return source !== undefined &&
          isPortEndpoint(source) &&
          source.port === rule.pairing.output &&
          graph.nodes[source.node]?.type === rule.open &&
          remainingStarts.has(nodeKey(source.node))
          ? [{ rule, start: nodeKey(source.node) }]
          : []
      })
    remainingEnds.delete(end)
    if (matches.length !== 1) {
      const scope = new Set([end, ...candidates])
      for (const start of candidates)
        for (const vertex of walk(children.get(start) ?? [], children, new Set([end]))) scope.add(vertex)
      refuse(matches.length > 1 || candidates.size > 1 ? 'ambiguous' : 'unmatched', scope)
      continue
    }
    const { rule, start } = matches[0]!
    remainingStarts.delete(start)
    const reached = walk(children.get(start) ?? [], children, new Set([end]))
    const scope = new Set([start, end, ...reached])
    if (hasCycle(scope, children, parents)) {
      refuse('cycle', scope)
      continue
    }
    const escapes = [...reached].some((id) => id !== end && (remainingEnds.has(id) || terminalOutputs.has(id)))
    // KJ-style expansion copies only descendants that also feed the close.
    // Moving a separate outgoing branch into Repeat would change its results.
    const ancestors = rule.pairing.kind === 'link' ? walk([end], parents, new Set([start])) : undefined
    if (!reached.has(end) || escapes || (ancestors !== undefined && [...reached].some((id) => !ancestors.has(id)))) {
      refuse('escape', scope)
      continue
    }
    reached.delete(end)
    discovered.push({
      scope,
      pair: {
        rule,
        open: start.slice(2),
        close,
        nodes: [...reached]
          .filter((id) => id.startsWith('n:'))
          .map((id) => id.slice(2))
          .sort(),
        reroutes: [...reached]
          .filter((id) => id.startsWith('r:'))
          .map((id) => id.slice(2))
          .sort(),
      },
    })
  }
  for (const start of remainingStarts)
    refuse('unmatched', new Set([start, ...walk(children.get(start) ?? [], children, ends)]))

  for (let a = 0; a < discovered.length; a++)
    for (let b = a + 1; b < discovered.length; b++) {
      const first = discovered[a]!.scope,
        second = discovered[b]!.scope
      if (![...first].some((id) => second.has(id))) continue
      if ([...first].every((id) => second.has(id)) || [...second].every((id) => first.has(id))) continue
      refuse('crossing', new Set([...first, ...second]))
    }
  // A refused outer loop invalidates its inner rewrites too: keep the whole
  // source loop intact, while independent loops remain eligible for import.
  let changed = true
  while (changed) {
    changed = false
    for (const { scope } of discovered) {
      if (![...scope].some((id) => unsafe.has(id)) || [...scope].every((id) => unsafe.has(id))) continue
      for (const id of scope) unsafe.add(id)
      changed = true
    }
  }
  return {
    pairs: discovered
      .filter(({ scope }) => ![...scope].some((id) => unsafe.has(id)))
      .sort((a, b) => a.scope.size - b.scope.size || a.pair.close.localeCompare(b.pair.close))
      .map(({ pair }) => pair),
    refusals,
  }
}
