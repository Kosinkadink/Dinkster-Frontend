/**
 * A required choice always has a stored key: the editor stores it, and a run
 * never makes one up. Storing the start key (the choice's default, else its
 * first option) keeps a saved node's rows, wires and cache key the same when
 * a pack later changes a default or reorders options. A group that grows by
 * hand stores its minimum members the same way: the node always shows them,
 * so they are not the user's to add. Record selections store the declared
 * field snapshot so a later removal cannot retarget a saved wire.
 */

import type { DynamicPortState, GraphDef, Json, WorkflowDocument } from '../format/document.js'
import { solveOccurrenceTypes } from '../compile/occurrence-solve.js'
import { asNodeId, isPortEndpoint, occurrenceKey, type LinkEndpoint, type NodeId } from '../ids.js'
import { graphAtInstancePath, subgraphDefIdOf } from '../invariants.js'
import type { SchemaResolver } from '../schema/derive-boundary.js'
import { buildGraphConnectivity, DEFAULT_ELAB_BUDGET, elaborateInterface } from '../schema/elaborate.js'
import { inputsOf } from '../schema/model.js'
import type { PatchOp } from './patch.js'
import type { TransactionBuilder } from './contract.js'

/** One node by graph and node id. */
export interface NodeAt {
  readonly graphId: string
  readonly nodeId: string
}

/**
 * Store required choice keys, minimum members and record field snapshots
 * that the given nodes show but have not stored. Storing one can bring
 * another into being, so each node repeats until nothing changes.
 */
export function storeStartState(tx: TransactionBuilder, resolve: SchemaResolver, nodes: Iterable<NodeAt>): void {
  for (const { graphId, nodeId } of nodes) {
    for (let pass = 0; pass < DEFAULT_ELAB_BUDGET.maxItems; pass++) {
      const graph = tx.current.graphs[graphId]
      const node = graph?.nodes[nodeId]
      if (!graph || !node || subgraphDefIdOf(node.type) !== undefined) break
      const schema = resolve(node.type)
      if (!schema) break
      const elaborated = elaborateInterface(
        schema,
        node,
        buildGraphConnectivity(graph)(asNodeId(nodeId)),
        { promoteGhosts: true },
      )
      const choices = Object.entries(elaborated.unstoredChoices ?? {})
      const minimums = Object.entries(elaborated.unstoredMinimums ?? {})
      const selections = Object.entries(elaborated.unstoredRecordSelections ?? {})
      if (choices.length === 0 && minimums.length === 0 && selections.length === 0) break
      const nodePath = ['graphs', graphId, 'nodes', nodeId]
      for (const [path, value] of selections) tx.set([...nodePath, 'values', path], value)
      if ((choices.length > 0 || minimums.length > 0) && node.dynamic === undefined) tx.set([...nodePath, 'dynamic'], {})
      for (const [path, key] of choices) {
        const state: DynamicPortState = { ...node.dynamic?.[path], selected: key }
        tx.set([...nodePath, 'dynamic', path], state as unknown as Json)
      }
      for (const [path, frame] of minimums) {
        const stored = node.dynamic?.[path]
        const seq = Math.max(stored?.seq ?? 0, frame.seq ?? 0)
        const state: DynamicPortState = { ...stored, members: [...(stored?.members ?? []), ...frame.members], ...(seq > 0 ? { seq } : {}) }
        tx.set([...nodePath, 'dynamic', path], state as unknown as Json)
      }
    }
  }
}

/** Every node of the document. */
export function allNodesOf(doc: WorkflowDocument): NodeAt[] {
  return Object.entries(doc.graphs).flatMap(([graphId, graph]) =>
    Object.keys(graph.nodes).map((nodeId) => ({ graphId, nodeId })))
}

/** Known list counts are stored with the edit, not by elaboration or execution. */
export function storeKnownListCounts(tx: TransactionBuilder, resolve: SchemaResolver): void {
  const visit = (graph: GraphDef, path: readonly NodeId[], ancestors: ReadonlySet<string>): void => {
    if (ancestors.has(graph.id)) return
    const nextAncestors = new Set([...ancestors, graph.id])
    const targets = Object.values(graph.nodes).flatMap((node) => {
      const schema = resolve(node.type)
      return schema === undefined ? [] : inputsOf(schema)
        .filter((input) => input.listCountOf !== undefined)
        .map((input) => ({ node, input }))
    })
    const facts = targets.length === 0 ? undefined : solveOccurrenceTypes(tx.current, resolve, graph.id, path)
    for (const { node, input } of targets) {
      const count = facts?.listCountOf(node.id, 'input', input.listCountOf!)
      if (count === undefined) continue
      const min = input.widget?.options['min']
      const max = input.widget?.options['max']
      if (typeof min === 'number' && count < min || typeof max === 'number' && count > max) continue
      if (path.length === 0) {
        if (node.values[input.id] !== count) tx.set(['graphs', graph.id, 'nodes', node.id, 'values', input.id], count)
      } else {
        const owner = { instancePath: path, node: node.id }
        const key = occurrenceKey(owner)
        const state = tx.current.occurrenceListCounts?.[key]
        if (state?.counts[input.id] === count) continue
        if (tx.current.occurrenceListCounts === undefined) tx.set(['occurrenceListCounts'], {})
        tx.set(['occurrenceListCounts', key], { owner, graphId: graph.id, counts: { ...state?.counts, [input.id]: count } } as unknown as Json)
      }
    }
    for (const node of Object.values(graph.nodes)) {
      const childId = subgraphDefIdOf(node.type)
      const child = childId === undefined ? undefined : tx.current.graphs[childId]
      if (child) visit(child, [...path, node.id], nextAncestors)
    }
  }
  const root = tx.current.graphs[tx.current.root]
  if (root) visit(root, [], new Set())
}

/** Removing an instance or a shared inner node removes its saved counts in the same transaction. */
export function pruneOccurrenceListCounts(tx: TransactionBuilder): void {
  for (const [key, state] of Object.entries(tx.current.occurrenceListCounts ?? {})) {
    const graph = graphAtInstancePath(tx.current, state.owner.instancePath)
    if (graph?.id !== state.graphId || graph.nodes[state.owner.node] === undefined) tx.remove(['occurrenceListCounts', key])
  }
  if (tx.current.occurrenceListCounts !== undefined && Object.keys(tx.current.occurrenceListCounts).length === 0) tx.remove(['occurrenceListCounts'])
}

/**
 * The nodes a transaction may have changed the rows of: nodes it wrote, and
 * the input ends of links it added or removed (a wire can move a leader or
 * a count formula).
 */
export function nodesChangedBy(doc: WorkflowDocument, forward: readonly PatchOp[]): NodeAt[] {
  const found = new Map<string, NodeAt>()
  const add = (graphId: string, nodeId: string): void => {
    found.set(JSON.stringify([graphId, nodeId]), { graphId, nodeId })
  }
  const addGraph = (graphId: string): void => {
    for (const nodeId of Object.keys(doc.graphs[graphId]?.nodes ?? {})) add(graphId, nodeId)
  }
  const addLink = (graphId: string, link: Json | undefined): void => {
    const to = (link as { to?: LinkEndpoint } | undefined)?.to
    if (to !== undefined && isPortEndpoint(to)) add(graphId, to.node)
  }
  for (const op of forward) {
    const [root, graphId, area, id] = op.path
    if (root !== 'graphs') continue
    if (graphId === undefined) {
      for (const graph of Object.keys(doc.graphs)) addGraph(graph)
      continue
    }
    const graph = String(graphId)
    if (area === undefined || ((area === 'nodes' || area === 'links') && id === undefined)) addGraph(graph)
    else if (area === 'nodes') add(graph, String(id))
    else if (area === 'links') {
      if (op.op !== 'remove') addLink(graph, op.path.length === 4 ? op.value : doc.graphs[graph]?.links[String(id)] as unknown as Json)
      if (op.op !== 'add') addLink(graph, op.path.length === 4 ? op.oldValue : undefined)
    }
  }
  return [...found.values()]
}
