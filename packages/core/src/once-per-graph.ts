import type { GraphDef } from './format/document.js'
import { noteWork } from './work-counts.js'

declare const __DINKSTER_COMPARE_INTERFACES__: boolean

const comparing = typeof __DINKSTER_COMPARE_INTERFACES__ !== 'undefined' && __DINKSTER_COMPARE_INTERFACES__

function sameWiring(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true
  if (a === null || b === null || typeof a !== 'object' || typeof b !== 'object') return false
  if (a instanceof Map || b instanceof Map) {
    if (!(a instanceof Map && b instanceof Map) || a.size !== b.size) return false
    const entries = b.entries()
    for (const [key, value] of a) {
      const other = entries.next().value!
      if (!sameWiring(key, other[0]) || !sameWiring(value, other[1])) return false
    }
    return true
  }
  if (a instanceof Set || b instanceof Set) {
    if (!(a instanceof Set && b instanceof Set) || a.size !== b.size) return false
    const values = b.values()
    for (const value of a) if (!sameWiring(value, values.next().value)) return false
    return true
  }
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!(Array.isArray(a) && Array.isArray(b)) || a.length !== b.length) return false
    return a.every((value, index) => sameWiring(value, b[index]))
  }
  const keys = Object.keys(a)
  const otherKeys = Object.keys(b)
  return keys.length === otherKeys.length && keys.every((key, index) => key === otherKeys[index] &&
    sameWiring((a as Record<string, unknown>)[key], (b as Record<string, unknown>)[key]))
}

/**
 * A whole-graph wiring table, built once for each graph. An edit replaces
 * the graph object, or at least its nodes, links, nets or boundary, so a
 * table never outlives the wiring it was read from. Test builds rebuild on
 * every reuse and fail if one of those was edited in place instead.
 */
export function oncePerGraph<Table, Result>(build: (def: GraphDef) => Table, use: (table: Table) => Result): (def: GraphDef) => Result {
  interface Kept {
    readonly nodes: GraphDef['nodes']
    readonly links: GraphDef['links']
    readonly nets: GraphDef['nets']
    readonly boundary: GraphDef['boundary'] | undefined
    readonly table: Table
    readonly result: Result
  }
  const kept = new WeakMap<GraphDef, Kept>()
  return (def) => {
    const entry = kept.get(def)
    if (entry === undefined || entry.nodes !== def.nodes || entry.links !== def.links || entry.nets !== def.nets || entry.boundary !== def.boundary) {
      noteWork('wiringIndexes')
      const table = build(def)
      const result = use(table)
      kept.set(def, { nodes: def.nodes, links: def.links, nets: def.nets, boundary: def.boundary, table, result })
      return result
    }
    if (comparing && !sameWiring(build(def), entry.table)) {
      throw new Error(`Graph '${def.id}' was edited in place after its wiring was read`)
    }
    return entry.result
  }
}
