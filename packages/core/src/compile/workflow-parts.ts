import type { GraphDef, LinkData, NamedNetData, NodeData, RerouteData, WorkflowDocument } from '../format/document.js'
import { isRerouteRef, type LinkEndpoint } from '../ids.js'
import { subgraphDefIdOf } from '../invariants.js'

/** The nodes and wires of one graph that belong to a part, in the graph's own order. */
export interface PartGraph {
  readonly id: string
  readonly nodes: readonly NodeData[]
  readonly links: readonly LinkData[]
  readonly nets: readonly NamedNetData[]
  readonly reroutes: readonly RerouteData[]
  /** What the graph holds besides its nodes and wires. */
  readonly rest: readonly unknown[]
}

/**
 * Everything a wire can reach from one node, in either direction: the nodes
 * wired together in a graph, and with a subgraph node the whole graph it
 * uses. Nothing is wired from one part to another, so types and values pass
 * only within a part.
 */
export interface WorkflowPart {
  readonly graphs: readonly PartGraph[]
}

const restOf = (def: GraphDef): readonly unknown[] => [def.name, def.boundary, def.keepUnusedPins, def.ext]

/** The parts of `document` that hold a node `wanted` names. */
export function workflowPartsWith(document: WorkflowDocument, wanted: (def: GraphDef, node: NodeData) => boolean): readonly WorkflowPart[] {
  const defs = Object.values(document.graphs)
  // One number for each node and reroute point, and one for each graph that stands for all of it when a node uses it.
  const parent: number[] = []
  const make = (): number => parent.push(parent.length) - 1
  const find = (at: number): number => {
    let root = at
    while (parent[root] !== root) root = parent[root]!
    while (parent[at] !== root) [at, parent[at]] = [parent[at]!, root]
    return root
  }
  const join = (a: number, b: number): void => { parent[find(a)] = find(b) }
  const whole = new Map<string, number>()
  const nodeAt = new Map<string, Map<string, number>>()
  const rerouteAt = new Map<string, Map<string, number>>()
  for (const def of defs) {
    whole.set(def.id, make())
    const nodes = new Map<string, number>()
    for (const id of Object.keys(def.nodes)) nodes.set(id, make())
    nodeAt.set(def.id, nodes)
    const reroutes = new Map<string, number>()
    for (const id of Object.keys(def.reroutes)) reroutes.set(id, make())
    rerouteAt.set(def.id, reroutes)
  }
  const used = new Set<string>()
  for (const def of defs) {
    const nodes = nodeAt.get(def.id)!
    const reroutes = rerouteAt.get(def.id)!
    const at = (end: LinkEndpoint): number | undefined => isRerouteRef(end) ? reroutes.get(end.reroute) : nodes.get(end.node)
    for (const node of Object.values(def.nodes)) {
      const child = subgraphDefIdOf(node.type)
      if (child === undefined || !whole.has(child)) continue
      used.add(child)
      join(nodes.get(node.id)!, whole.get(child)!)
    }
    for (const link of Object.values(def.links)) {
      const from = at(link.from)
      const to = at(link.to)
      if (from !== undefined && to !== undefined) join(from, to)
    }
    for (const net of Object.values(def.nets)) {
      const source = nodes.get(net.source.node)
      for (const sink of net.sinks) {
        const to = nodes.get(sink.node)
        if (source !== undefined && to !== undefined) join(source, to)
      }
    }
  }
  for (const id of used) {
    const all = whole.get(id)!
    for (const at of nodeAt.get(id)!.values()) join(at, all)
    for (const at of rerouteAt.get(id)!.values()) join(at, all)
  }
  const parts = new Map<number, PartGraph[]>()
  for (const def of defs) {
    const nodes = nodeAt.get(def.id)!
    for (const node of Object.values(def.nodes)) {
      if (wanted(def, node)) parts.set(find(nodes.get(node.id)!), [])
    }
  }
  if (parts.size === 0) return []
  for (const def of defs) {
    const nodes = nodeAt.get(def.id)!
    const reroutes = rerouteAt.get(def.id)!
    const at = (end: LinkEndpoint): number | undefined => isRerouteRef(end) ? reroutes.get(end.reroute) : nodes.get(end.node)
    const mine = new Map<PartGraph[], { nodes: NodeData[]; links: LinkData[]; nets: NamedNetData[]; reroutes: RerouteData[] }>()
    const into = (vertex: number | undefined) => {
      const part = vertex === undefined ? undefined : parts.get(find(vertex))
      if (part === undefined) return undefined
      let graph = mine.get(part)
      if (graph === undefined) {
        mine.set(part, graph = { nodes: [], links: [], nets: [], reroutes: [] })
        part.push({ id: def.id, ...graph, rest: restOf(def) })
      }
      return graph
    }
    for (const node of Object.values(def.nodes)) into(nodes.get(node.id))?.nodes.push(node)
    // A wire with one end missing stays with the end it has.
    for (const link of Object.values(def.links)) into(at(link.from) ?? at(link.to))?.links.push(link)
    for (const net of Object.values(def.nets)) into(nodes.get(net.source.node) ?? net.sinks.map((sink) => nodes.get(sink.node)).find((to) => to !== undefined))?.nets.push(net)
    for (const reroute of Object.values(def.reroutes)) into(reroutes.get(reroute.id))?.reroutes.push(reroute)
  }
  return [...parts.values()].map((graphs) => ({ graphs }))
}

const sameObjects = (a: readonly unknown[], b: readonly unknown[]): boolean => a.length === b.length && a.every((value, index) => value === b[index])

/** Whether two parts hold the same node, wire and boundary objects, so nothing in one was edited since the other. */
export function samePart(a: WorkflowPart, b: WorkflowPart): boolean {
  return a.graphs.length === b.graphs.length && a.graphs.every((graph, index) => {
    const other = b.graphs[index]!
    return graph.id === other.id && sameObjects(graph.nodes, other.nodes) && sameObjects(graph.links, other.links) &&
      sameObjects(graph.nets, other.nets) && sameObjects(graph.reroutes, other.reroutes) && sameObjects(graph.rest, other.rest)
  })
}

/** `document` with only the nodes and wires of `parts`. Its root graph stays, empty when no part reaches it. */
export function documentOfParts(document: WorkflowDocument, parts: readonly WorkflowPart[]): WorkflowDocument {
  const held = new Map<string, PartGraph[]>()
  for (const part of parts) {
    for (const graph of part.graphs) {
      const all = held.get(graph.id)
      if (all === undefined) held.set(graph.id, [graph])
      else all.push(graph)
    }
  }
  const byId = <T extends { readonly id: string }>(graphs: readonly PartGraph[], pick: (graph: PartGraph) => readonly T[]): Record<string, T> =>
    Object.fromEntries(graphs.flatMap(pick).map((entry) => [entry.id, entry]))
  const graphs: Record<string, GraphDef> = {}
  for (const def of Object.values(document.graphs)) {
    const mine = held.get(def.id) ?? []
    if (mine.length === 0 && def.id !== document.root) continue
    graphs[def.id] = { ...def, nodes: byId(mine, (graph) => graph.nodes), links: byId(mine, (graph) => graph.links),
      nets: byId(mine, (graph) => graph.nets), reroutes: byId(mine, (graph) => graph.reroutes) }
  }
  return { ...document, graphs }
}
