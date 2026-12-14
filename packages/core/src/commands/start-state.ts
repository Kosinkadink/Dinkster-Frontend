/**
 * A required choice always has a stored key: the editor stores it, and a run
 * never makes one up. Storing the start key (the choice's default, else its
 * first option) keeps a saved node's rows, wires and cache key the same when
 * a pack later changes a default or reorders options. A group that grows by
 * hand stores its minimum members the same way: the node always shows them,
 * so they are not the user's to add. Record selections store the declared
 * field snapshot so a later removal cannot retarget a saved wire.
 */

import type {
  DynamicPortState,
  GraphDef,
  Json,
  WorkflowDocument,
} from "../format/document.js";
import { solveOccurrenceTypes } from "../compile/occurrence-solve.js";
import {
  asNodeId,
  isPortEndpoint,
  occurrenceKey,
  type LinkEndpoint,
  type NodeId,
} from "../ids.js";
import { graphAtInstancePath, subgraphDefIdOf } from "../invariants.js";
import type { SchemaResolver } from "../schema/derive-boundary.js";
import {
  buildGraphConnectivity,
  DEFAULT_ELAB_BUDGET,
  elaborateInterface,
} from "../schema/elaborate.js";
import { inputsOf, type InputSpec, type NodeSchema } from "../schema/model.js";
import type { PatchOp } from "./patch.js";
import type { TransactionBuilder } from "./contract.js";

/** One node by graph and node id. */
export interface NodeAt {
  readonly graphId: string;
  readonly nodeId: string;
}

/**
 * Store required choice keys, minimum members and record field snapshots
 * that the given nodes show but have not stored. Storing one can bring
 * another into being, so each node repeats until nothing changes.
 */
export function storeStartState(
  tx: TransactionBuilder,
  resolve: SchemaResolver,
  nodes: Iterable<NodeAt>,
): void {
  for (const { graphId, nodeId } of nodes) {
    for (let pass = 0; pass < DEFAULT_ELAB_BUDGET.maxItems; pass++) {
      const graph = tx.current.graphs[graphId];
      const node = graph?.nodes[nodeId];
      if (!graph || !node || subgraphDefIdOf(node.type) !== undefined) break;
      const schema = resolve(node.type);
      if (!schema) break;
      const elaborated = elaborateInterface(
        schema,
        node,
        buildGraphConnectivity(graph)(asNodeId(nodeId)),
        { promoteGhosts: true },
      );
      const choices = Object.entries(elaborated.unstoredChoices ?? {});
      const minimums = Object.entries(elaborated.unstoredMinimums ?? {});
      const selections = Object.entries(
        elaborated.unstoredRecordSelections ?? {},
      );
      if (
        choices.length === 0 &&
        minimums.length === 0 &&
        selections.length === 0
      )
        break;
      const nodePath = ["graphs", graphId, "nodes", nodeId];
      for (const [path, value] of selections)
        tx.set([...nodePath, "values", path], value);
      if (
        (choices.length > 0 || minimums.length > 0) &&
        node.dynamic === undefined
      )
        tx.set([...nodePath, "dynamic"], {});
      for (const [path, key] of choices) {
        const state: DynamicPortState = {
          ...node.dynamic?.[path],
          selected: key,
        };
        tx.set([...nodePath, "dynamic", path], state as unknown as Json);
      }
      for (const [path, frame] of minimums) {
        const stored = node.dynamic?.[path];
        const seq = Math.max(stored?.seq ?? 0, frame.seq ?? 0);
        const state: DynamicPortState = {
          ...stored,
          members: [...(stored?.members ?? []), ...frame.members],
          ...(seq > 0 ? { seq } : {}),
        };
        tx.set([...nodePath, "dynamic", path], state as unknown as Json);
      }
    }
  }
}

/** Every node of the document. */
export function allNodesOf(doc: WorkflowDocument): NodeAt[] {
  return Object.entries(doc.graphs).flatMap(([graphId, graph]) =>
    Object.keys(graph.nodes).map((nodeId) => ({ graphId, nodeId })),
  );
}

declare const __DINKSTER_COMPARE_INTERFACES__: boolean;
const comparingListCountScan =
  typeof __DINKSTER_COMPARE_INTERFACES__ !== "undefined" &&
  __DINKSTER_COMPARE_INTERFACES__;
const listCountInputsBySchema = new WeakMap<NodeSchema, readonly InputSpec[]>();

function listCountInputsOf(
  schema: NodeSchema | undefined,
): readonly InputSpec[] {
  if (schema === undefined) return [];
  let found = listCountInputsBySchema.get(schema);
  if (found === undefined) {
    found = inputsOf(schema).filter((input) => input.listCountOf !== undefined);
    listCountInputsBySchema.set(schema, found);
  }
  return found;
}

interface GraphListCountSummary {
  readonly catalogSchemas: ReadonlyMap<string, NodeSchema | undefined>;
  readonly catalogTargetNodes: readonly {
    readonly nodeId: NodeId;
    readonly inputs: readonly InputSpec[];
  }[];
  readonly subgraphNodes: readonly {
    readonly nodeId: NodeId;
    readonly childId: string;
  }[];
}

const graphListCountSummaries = new WeakMap<
  GraphDef["nodes"],
  GraphListCountSummary
>();

function summarizeGraphListCounts(
  graph: GraphDef,
  resolve: SchemaResolver,
): GraphListCountSummary {
  const existing = graphListCountSummaries.get(graph.nodes);
  if (
    existing !== undefined &&
    [...existing.catalogSchemas].every(
      ([type, schema]) => resolve(type) === schema,
    )
  ) {
    return existing;
  }
  const catalogSchemas = new Map<string, NodeSchema | undefined>();
  const catalogTargetNodes: {
    readonly nodeId: NodeId;
    readonly inputs: readonly InputSpec[];
  }[] = [];
  const subgraphNodes: { readonly nodeId: NodeId; readonly childId: string }[] =
    [];
  for (const node of Object.values(graph.nodes)) {
    const childId = subgraphDefIdOf(node.type);
    if (childId !== undefined) {
      subgraphNodes.push({ nodeId: node.id, childId });
      continue;
    }
    let schema = catalogSchemas.get(node.type);
    if (!catalogSchemas.has(node.type)) {
      schema = resolve(node.type);
      catalogSchemas.set(node.type, schema);
    }
    const inputs = listCountInputsOf(schema);
    if (inputs.length > 0) catalogTargetNodes.push({ nodeId: node.id, inputs });
  }
  const summary: GraphListCountSummary = {
    catalogSchemas,
    catalogTargetNodes,
    subgraphNodes,
  };
  graphListCountSummaries.set(graph.nodes, summary);
  return summary;
}

/** Known list counts are stored with the edit, not by elaboration or execution. */
export function storeKnownListCounts(
  tx: TransactionBuilder,
  resolve: SchemaResolver,
): void {
  const summaryByGraph = new Map<string, GraphListCountSummary>();
  const summaryOf = (graph: GraphDef): GraphListCountSummary => {
    let s = summaryByGraph.get(graph.id);
    if (s === undefined)
      summaryByGraph.set(
        graph.id,
        (s = summarizeGraphListCounts(graph, resolve)),
      );
    return s;
  };
  const subtreeHasTargets = new Map<string, boolean>();
  const hasTargetsInSubtree = (
    graphId: string,
    stack: ReadonlySet<string>,
  ): boolean => {
    const known = subtreeHasTargets.get(graphId);
    if (known !== undefined) return known;
    if (stack.has(graphId)) return false;
    const graph = tx.current.graphs[graphId];
    if (graph === undefined) {
      subtreeHasTargets.set(graphId, false);
      return false;
    }
    const s = summaryOf(graph);
    if (s.catalogTargetNodes.length > 0) {
      subtreeHasTargets.set(graphId, true);
      return true;
    }
    const nextStack = new Set([...stack, graphId]);
    for (const sub of s.subgraphNodes) {
      const subNode = graph.nodes[sub.nodeId];
      if (
        subNode !== undefined &&
        listCountInputsOf(resolve(subNode.type)).length > 0
      ) {
        subtreeHasTargets.set(graphId, true);
        return true;
      }
      if (hasTargetsInSubtree(sub.childId, nextStack)) {
        subtreeHasTargets.set(graphId, true);
        return true;
      }
    }
    subtreeHasTargets.set(graphId, false);
    return false;
  };

  const visitedTargets: string[] = [];
  const visit = (
    graph: GraphDef,
    path: readonly NodeId[],
    ancestors: ReadonlySet<string>,
  ): void => {
    if (ancestors.has(graph.id)) return;
    if (!hasTargetsInSubtree(graph.id, ancestors)) return;
    const nextAncestors = new Set([...ancestors, graph.id]);
    const s = summaryOf(graph);
    const targets: {
      readonly node: GraphDef["nodes"][string];
      readonly input: InputSpec;
    }[] = [];
    for (const entry of s.catalogTargetNodes) {
      const node = graph.nodes[entry.nodeId];
      if (node !== undefined)
        for (const input of entry.inputs) targets.push({ node, input });
    }
    for (const sub of s.subgraphNodes) {
      const node = graph.nodes[sub.nodeId];
      if (node === undefined) continue;
      for (const input of listCountInputsOf(resolve(node.type)))
        targets.push({ node, input });
    }
    // Preserve exact def.nodes order when both catalog and subgraph targets exist in the same graph.
    if (
      targets.length > 1 &&
      s.subgraphNodes.length > 0 &&
      s.catalogTargetNodes.length > 0
    ) {
      const order = new Map(
        Object.keys(graph.nodes).map((id, index) => [id, index]),
      );
      targets.sort(
        (a, b) => (order.get(a.node.id) ?? 0) - (order.get(b.node.id) ?? 0),
      );
    }
    if (comparingListCountScan) {
      for (const { node, input } of targets)
        visitedTargets.push(
          JSON.stringify([path, graph.id, node.id, input.id]),
        );
    }
    const facts =
      targets.length === 0
        ? undefined
        : solveOccurrenceTypes(tx.current, resolve, graph.id, path);
    for (const { node, input } of targets) {
      const count = facts?.listCountOf(node.id, "input", input.listCountOf!);
      if (count === undefined) continue;
      const min = input.widget?.options["min"];
      const max = input.widget?.options["max"];
      if (
        (typeof min === "number" && count < min) ||
        (typeof max === "number" && count > max)
      )
        continue;
      if (path.length === 0) {
        if (node.values[input.id] !== count)
          tx.set(
            ["graphs", graph.id, "nodes", node.id, "values", input.id],
            count,
          );
      } else {
        const owner = { instancePath: path, node: node.id };
        const key = occurrenceKey(owner);
        const state = tx.current.occurrenceListCounts?.[key];
        if (state?.counts[input.id] === count) continue;
        if (tx.current.occurrenceListCounts === undefined)
          tx.set(["occurrenceListCounts"], {});
        tx.set(["occurrenceListCounts", key], {
          owner,
          graphId: graph.id,
          counts: { ...state?.counts, [input.id]: count },
        } as unknown as Json);
      }
    }
    for (const sub of s.subgraphNodes) {
      const child = tx.current.graphs[sub.childId];
      if (child && hasTargetsInSubtree(child.id, nextAncestors))
        visit(child, [...path, sub.nodeId], nextAncestors);
    }
  };
  const root = tx.current.graphs[tx.current.root];
  if (root) visit(root, [], new Set());
  if (comparingListCountScan && root) {
    const freshTargets: string[] = [];
    const checkFresh = (
      graph: GraphDef,
      path: readonly NodeId[],
      ancestors: ReadonlySet<string>,
    ): void => {
      if (ancestors.has(graph.id)) return;
      const nextAncestors = new Set([...ancestors, graph.id]);
      for (const node of Object.values(graph.nodes)) {
        const schema = resolve(node.type);
        if (schema !== undefined) {
          for (const input of inputsOf(schema)) {
            if (input.listCountOf !== undefined)
              freshTargets.push(
                JSON.stringify([path, graph.id, node.id, input.id]),
              );
          }
        }
      }
      for (const node of Object.values(graph.nodes)) {
        const childId = subgraphDefIdOf(node.type);
        const child =
          childId === undefined ? undefined : tx.current.graphs[childId];
        if (child) checkFresh(child, [...path, node.id], nextAncestors);
      }
    };
    checkFresh(root, [], new Set());
    if (JSON.stringify(visitedTargets) !== JSON.stringify(freshTargets)) {
      throw new Error(
        "Summarized list-count target scan differs from fresh walk",
      );
    }
  }
}

/** Removing an instance or a shared inner node removes its saved counts in the same transaction. */
export function pruneOccurrenceListCounts(tx: TransactionBuilder): void {
  for (const [key, state] of Object.entries(
    tx.current.occurrenceListCounts ?? {},
  )) {
    const graph = graphAtInstancePath(tx.current, state.owner.instancePath);
    if (
      graph?.id !== state.graphId ||
      graph.nodes[state.owner.node] === undefined
    )
      tx.remove(["occurrenceListCounts", key]);
  }
  if (
    tx.current.occurrenceListCounts !== undefined &&
    Object.keys(tx.current.occurrenceListCounts).length === 0
  )
    tx.remove(["occurrenceListCounts"]);
}

/**
 * The nodes a transaction may have changed the rows of: nodes it wrote, and
 * the input ends of links it added or removed (a wire can move a leader or
 * a count formula).
 */
export function nodesChangedBy(
  doc: WorkflowDocument,
  forward: readonly PatchOp[],
): NodeAt[] {
  const found = new Map<string, NodeAt>();
  const add = (graphId: string, nodeId: string): void => {
    found.set(JSON.stringify([graphId, nodeId]), { graphId, nodeId });
  };
  const addGraph = (graphId: string): void => {
    for (const nodeId of Object.keys(doc.graphs[graphId]?.nodes ?? {}))
      add(graphId, nodeId);
  };
  const addLink = (graphId: string, link: Json | undefined): void => {
    const to = (link as { to?: LinkEndpoint } | undefined)?.to;
    if (to !== undefined && isPortEndpoint(to)) add(graphId, to.node);
  };
  for (const op of forward) {
    const [root, graphId, area, id] = op.path;
    if (root !== "graphs") continue;
    if (graphId === undefined) {
      for (const graph of Object.keys(doc.graphs)) addGraph(graph);
      continue;
    }
    const graph = String(graphId);
    if (
      area === undefined ||
      ((area === "nodes" || area === "links") && id === undefined)
    )
      addGraph(graph);
    else if (area === "nodes") add(graph, String(id));
    else if (area === "links") {
      if (op.op !== "remove")
        addLink(
          graph,
          op.path.length === 4
            ? op.value
            : (doc.graphs[graph]?.links[String(id)] as unknown as Json),
        );
      if (op.op !== "add")
        addLink(graph, op.path.length === 4 ? op.oldValue : undefined);
    }
  }
  return [...found.values()];
}
