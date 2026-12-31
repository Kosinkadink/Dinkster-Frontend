/**
 * Blueprint materialization: turn a blueprint body (a full workflow
 * document whose ROOT graph is a boundary subgraph definition) into fresh
 * definitions ready for `subgraph.import` into a target document.
 *
 * COPY semantics by contract: every materialization allocates fresh
 * definition ids in the target document and rewrites internal '#<id>'
 * references, so the inserted subgraph has no link back to the blueprint -
 * editing the local copy never syncs anywhere. Only the root's referenced
 * cone is imported (a body may carry unreferenced defs; they stay behind).
 *
 * The body must already be a VALIDATED document (loadDocument), so this
 * function only checks blueprint-specific structure: the root exists and
 * has a boundary (a boundary is what makes a definition instantiable as a
 * node - a plain workflow is not a blueprint).
 */

import { diag, type Diagnostic } from './diagnostics.js'
import { boundaryItems, FORMAT_VERSION, regionContractShapeProblems, type GraphDef, type GraphViewState, type Json, type RegionContract, type WorkflowDocument } from './format/document.js'
import { asNodeId, occurrenceKey, type GraphDefId, type LineageId } from './ids.js'
import { subgraphDefIdOf } from './invariants.js'

const repeatKey = 'dinkster.blueprintRepeat'

/** The definition ids `rootId` reaches through '#<id>' node types, root first. */
function definitionCone(graphs: Readonly<Record<string, GraphDef>>, rootId: string): string[] {
  const cone: string[] = []
  const visited = new Set<string>()
  const visit = (defId: string): void => {
    if (visited.has(defId)) return
    visited.add(defId)
    const def = graphs[defId]
    if (!def) return // dangling ref: validated docs cannot have one; skip
    cone.push(defId)
    for (const node of Object.values(def.nodes)) {
      const ref = subgraphDefIdOf(node.type)
      if (ref !== undefined) visit(ref)
    }
  }
  visit(rootId)
  return cone
}

/**
 * The blueprint body for one subgraph node: a standalone document whose
 * root is the node's definition, carrying the definitions it uses inside
 * and their node positions. A detached copy - nothing links it back to the
 * source document.
 *
 * The values set on the node itself become the blueprint's starting values:
 * each promoted input's value is written into the inner field it is bound
 * to, which is where a placed subgraph reads its default from. Repeat owns
 * its contract and index/until wires outside the definition. Keep these on
 * the blueprint document so they never become shared definition settings.
 */
export function blueprintFromSubgraph(
  source: WorkflowDocument,
  graphId: string,
  nodeId: string,
  lineage: LineageId,
  instancePath: readonly string[] = [],
): { readonly ok: true; readonly document: WorkflowDocument } | BlueprintRejection {
  const node = source.graphs[graphId]?.nodes[nodeId]
  const rootId = node === undefined ? undefined : subgraphDefIdOf(node.type)
  const rootDef = rootId === undefined ? undefined : source.graphs[rootId]
  if (node === undefined || rootId === undefined || rootDef?.boundary === undefined) {
    return {
      ok: false,
      diagnostics: [diag('error', 'command', 'blueprint.notSubgraph', `node '${nodeId}' is not a subgraph node with a boundary`)],
    }
  }
  const graphs: Record<string, GraphDef> = {}
  const view: Record<string, GraphViewState> = {}
  for (const defId of definitionCone(source.graphs, rootId)) {
    graphs[defId] = source.graphs[defId]!
    const gv = source.view.graphs[defId]
    if (gv !== undefined) view[defId] = gv
  }
  const innerNodes = { ...rootDef.nodes }
  for (const item of boundaryItems(rootDef.boundary, 'inputs')) {
    if (item.binds.kind !== 'port') continue
    const inner = innerNodes[item.binds.node]
    if (inner === undefined) continue
    const selected = !item.alsoBinds?.length ? node.dynamic?.[item.id]?.selected : undefined
    innerNodes[item.binds.node] = {
      ...inner,
      ...(item.promoted === true && Object.hasOwn(node.values, item.id)
        ? { values: { ...inner.values, [item.binds.port]: node.values[item.id] as Json } } : {}),
      ...(selected !== undefined ? { dynamic: { ...inner.dynamic,
        [item.binds.port]: { ...inner.dynamic?.[item.binds.port], selected },
      } } : {}),
    }
  }
  graphs[rootId] = { ...rootDef, nodes: innerNodes }
  const region = node.region
  const count = region?.countPort === undefined ? undefined : node.values[region.countPort]
  const topology = region && source.occurrenceTopologies?.[occurrenceKey({ instancePath: instancePath.map(asNodeId), node: node.id })]
  let wiring: Json | undefined
  if (topology?.bodyGraph === rootId) {
    // Boundary routes and projected suppressions identify the old parent.
    const links = Object.fromEntries(Object.entries(topology.links).filter(([, link]) =>
      link.from.kind === 'body' && link.to.kind === 'body'))
    const suppressed = topology.suppressedDeliveries?.filter(item => item.kind !== 'projectedLeg')
    if (Object.keys(links).length) wiring = {
      links, nextOrdinal: topology.nextOrdinal,
      ...(topology.actorCursors && { actorCursors: topology.actorCursors }),
      ...(topology.reroutes && { reroutes: topology.reroutes }),
      ...(suppressed?.length && { suppressedDeliveries: suppressed }),
    } as unknown as Json
  }
  return {
    ok: true,
    document: {
      format: 'dinkster-workflow',
      formatVersion: FORMAT_VERSION,
      lineage,
      root: rootId as GraphDefId,
      graphs,
      view: { graphs: view },
      ...(region && { ext: { [repeatKey]: { region: region as unknown as Json,
        ...(count !== undefined && { count }), ...(wiring && { wiring }) } } }),
      ...(source.environment !== undefined ? { environment: source.environment } : {}),
      meta: { title: rootDef.name },
    },
  }
}

export interface BlueprintMaterialization {
  readonly ok: true
  /** Fresh-keyed definitions for subgraph.import (root cone only). */
  readonly graphs: Readonly<Record<string, GraphDef>>
  /** Matching per-graph view state (node positions survive the copy). */
  readonly view: Readonly<Record<string, GraphViewState>>
  /** The fresh id of the instantiable root definition. */
  readonly rootId: string
  readonly repeat?: { readonly region: RegionContract; readonly count?: Json; readonly wiring?: Json }
}

export interface BlueprintRejection {
  readonly ok: false
  readonly diagnostics: readonly Diagnostic[]
}

/** An absent contract is an ordinary blueprint; a malformed one cannot be placed. */
export function blueprintRepeat(body: WorkflowDocument): BlueprintMaterialization['repeat'] | null {
  const repeat = body.ext?.[repeatKey] as BlueprintMaterialization['repeat']
  return repeat !== undefined && regionContractShapeProblems(repeat?.region).length ? null : repeat
}

/**
 * Compute fresh-keyed graph defs for inserting `blueprint`'s root subgraph
 * into `target`. Pure: allocates ids against the target's current keys;
 * dispatch the result in the SAME turn it was computed (a stale target
 * risks id collisions, which subgraph.import then rejects atomically).
 */
export function materializeBlueprint(
  target: WorkflowDocument,
  blueprint: WorkflowDocument,
): BlueprintMaterialization | BlueprintRejection {
  const rootDef = blueprint.graphs[blueprint.root]
  if (!rootDef) {
    return {
      ok: false,
      diagnostics: [diag('error', 'import', 'blueprint.rootMissing', `blueprint root graph '${blueprint.root}' not found`)],
    }
  }
  if (!rootDef.boundary) {
    return {
      ok: false,
      diagnostics: [
        diag('error', 'import', 'blueprint.noBoundary', 'blueprint root graph has no boundary; only boundary subgraphs are insertable as nodes'),
      ],
    }
  }

  // Root cone: the root def plus everything reachable through '#<id>' node
  // types. Cycles cannot occur in a validated document (no-recursion
  // invariant) but the visited set keeps this robust regardless.
  const cone = definitionCone(blueprint.graphs, blueprint.root)

  // Fresh ids: smallest unused g<n> in the target, in cone discovery order
  // (root first). Deterministic given (target, blueprint).
  const used = new Set(Object.keys(target.graphs))
  let n = 0
  const nextId = (): string => {
    while (used.has(`g${n}`)) n += 1
    const id = `g${n}`
    used.add(id)
    return id
  }
  const rename = new Map<string, string>()
  for (const oldId of cone) rename.set(oldId, nextId())

  const graphs: Record<string, GraphDef> = {}
  const view: Record<string, GraphViewState> = {}
  for (const oldId of cone) {
    const newId = rename.get(oldId)!
    const def = blueprint.graphs[oldId]!
    // Rewrite internal subgraph references; leave every other type alone
    // (unresolvable node types stay as data - the placeholder story).
    const nodes = Object.fromEntries(
      Object.entries(def.nodes).map(([nid, node]) => {
        const ref = subgraphDefIdOf(node.type)
        const mapped = ref !== undefined ? rename.get(ref) : undefined
        return [nid, mapped !== undefined ? { ...node, type: `#${mapped}` } : node]
      }),
    )
    graphs[newId] = { ...def, id: newId as GraphDefId, nodes }
    const gv = blueprint.view.graphs[oldId]
    if (gv !== undefined) view[newId] = gv
  }

  const repeat = blueprintRepeat(blueprint)
  if (repeat === null) {
    return { ok: false, diagnostics: [diag('error', 'import', 'blueprint.invalidRepeat', 'Invalid blueprint repeat contract')] }
  }
  return { ok: true, graphs, view, rootId: rename.get(blueprint.root)!, ...(repeat && { repeat }) }
}
