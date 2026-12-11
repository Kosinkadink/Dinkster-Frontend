import type { GraphDef } from './format/document.js'
import { noteWork } from './work-counts.js'

declare const __DINKSTER_COMPARE_INTERFACES__: boolean

const comparing = typeof __DINKSTER_COMPARE_INTERFACES__ !== 'undefined' && __DINKSTER_COMPARE_INTERFACES__
const plain = (_key: string, value: unknown): unknown =>
  value instanceof Map ? [...value] : value instanceof Set ? [...value] : value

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
    if (comparing && JSON.stringify(build(def), plain) !== JSON.stringify(entry.table, plain)) {
      throw new Error(`Graph '${def.id}' was edited in place after its wiring was read`)
    }
    return entry.result
  }
}
