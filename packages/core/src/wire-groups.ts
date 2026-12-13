import type { GraphDef, LinkData, NamedNetData, RerouteData } from './format/document.js'
import { isRerouteRef, type LinkEndpoint } from './ids.js'
import { noteWork } from './work-counts.js'

/** The wires that join one group of nodes, in the graph's own order. */
export interface WireGroup {
  /** Every node id a wire of the group names, whether or not the graph holds that node. */
  readonly nodes: readonly string[]
  readonly links: readonly LinkData[]
  readonly nets: readonly NamedNetData[]
  readonly reroutes: readonly RerouteData[]
}

/**
 * A graph's nodes grouped by its wires: two nodes are in one group when
 * wires lead from one to the other in any direction. A node no wire names
 * is in no group. Types, counts and values pass only along wires, so
 * nothing worked out from the wiring of one group depends on another.
 */
export interface WireGroups {
  readonly groupOf: ReadonlyMap<string, number>
  readonly groups: readonly WireGroup[]
}

interface Kept {
  readonly nets: GraphDef['nets']
  readonly reroutes: GraphDef['reroutes']
  readonly found: WireGroups
}

// By the links object, so an edit that changes no wire reuses the groups of the graph before it.
const kept = new WeakMap<GraphDef['links'], Kept>()

export function wireGroupsOf(def: Pick<GraphDef, 'links' | 'nets' | 'reroutes'>): WireGroups {
  const known = kept.get(def.links)
  if (known !== undefined && known.nets === def.nets && known.reroutes === def.reroutes) return known.found
  noteWork('wiringIndexes')
  const parent: number[] = []
  const at = new Map<string, number>()
  const vertex = (key: string): number => {
    let index = at.get(key)
    if (index === undefined) at.set(key, index = parent.push(parent.length) - 1)
    return index
  }
  const find = (index: number): number => {
    let root = index
    while (parent[root] !== root) root = parent[root]!
    while (parent[index] !== root) [index, parent[index]] = [parent[index]!, root]
    return root
  }
  // Node and reroute ids are told apart by their first character.
  const end = (ref: LinkEndpoint): number => vertex(isRerouteRef(ref) ? `r${ref.reroute}` : `n${ref.node}`)
  const join = (a: number, b: number): void => { parent[find(a)] = find(b) }
  for (const link of Object.values(def.links)) join(end(link.from), end(link.to))
  for (const net of Object.values(def.nets)) {
    const source = vertex(`n${net.source.node}`)
    for (const sink of net.sinks) join(source, vertex(`n${sink.node}`))
  }
  const indexOfRoot = new Map<number, number>()
  const groups: { nodes: string[]; links: LinkData[]; nets: NamedNetData[]; reroutes: RerouteData[] }[] = []
  const groupAt = (index: number): number => {
    const root = find(index)
    let group = indexOfRoot.get(root)
    if (group === undefined) {
      indexOfRoot.set(root, group = groups.length)
      groups.push({ nodes: [], links: [], nets: [], reroutes: [] })
    }
    return group
  }
  const groupOf = new Map<string, number>()
  for (const [key, index] of at) {
    if (!key.startsWith('n')) continue
    const group = groupAt(index)
    groupOf.set(key.slice(1), group)
    groups[group]!.nodes.push(key.slice(1))
  }
  for (const link of Object.values(def.links)) groups[groupAt(end(link.from))]!.links.push(link)
  for (const net of Object.values(def.nets)) groups[groupAt(vertex(`n${net.source.node}`))]!.nets.push(net)
  // A graph written by hand may leave its reroute points out.
  for (const reroute of Object.values(def.reroutes ?? {})) {
    const index = at.get(`r${reroute.id}`)
    if (index !== undefined) groups[groupAt(index)]!.reroutes.push(reroute)
  }
  const found = { groupOf, groups }
  kept.set(def.links, { nets: def.nets, reroutes: def.reroutes, found })
  return found
}
