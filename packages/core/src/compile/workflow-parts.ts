import type {
  GraphDef,
  LinkData,
  NamedNetData,
  NodeData,
  RerouteData,
  WorkflowDocument,
} from "../format/document.js";
import { isRerouteRef, type LinkEndpoint } from "../ids.js";
import { subgraphDefIdOf } from "../invariants.js";
import { graphWiresOf, wireTouchedNodes } from "../schema/solve.js";
import { wireGroupsOf } from "../wire-groups.js";

/** The nodes and wires of one graph that belong to a part, in the graph's own order. */
export interface PartGraph {
  readonly id: string;
  readonly nodes: readonly NodeData[];
  readonly links: readonly LinkData[];
  readonly nets: readonly NamedNetData[];
  readonly reroutes: readonly RerouteData[];
  /** What the graph holds besides its nodes and wires. */
  readonly rest: readonly unknown[];
}

/**
 * Everything a wire can reach from one node, in either direction: the nodes
 * wired together in a graph, and with a subgraph node the whole graph it
 * uses. Nothing is wired from one part to another, so types and values pass
 * only within a part.
 */
export interface WorkflowPart {
  readonly graphs: readonly PartGraph[];
}

const restOf = (def: GraphDef): readonly unknown[] => [
  def.name,
  def.boundary,
  def.keepUnusedPins,
  def.ext,
];

/** The parts of `document` that hold a node `wanted` names. */
export function workflowPartsWith(
  document: WorkflowDocument,
  wanted: (def: GraphDef, node: NodeData) => boolean,
): readonly WorkflowPart[] {
  const defs = Object.values(document.graphs);
  // One number for each node and reroute point, and one for each graph that stands for all of it when a node uses it.
  const parent: number[] = [];
  const make = (): number => parent.push(parent.length) - 1;
  const find = (at: number): number => {
    let root = at;
    while (parent[root] !== root) root = parent[root]!;
    while (parent[at] !== root) [at, parent[at]] = [parent[at]!, root];
    return root;
  };
  const join = (a: number, b: number): void => {
    parent[find(a)] = find(b);
  };
  const whole = new Map<string, number>();
  const nodeAt = new Map<string, Map<string, number>>();
  const rerouteAt = new Map<string, Map<string, number>>();
  for (const def of defs) {
    whole.set(def.id, make());
    const nodes = new Map<string, number>();
    for (const id of Object.keys(def.nodes)) nodes.set(id, make());
    nodeAt.set(def.id, nodes);
    const reroutes = new Map<string, number>();
    for (const id of Object.keys(def.reroutes)) reroutes.set(id, make());
    rerouteAt.set(def.id, reroutes);
  }
  const used = new Set<string>();
  for (const def of defs) {
    const nodes = nodeAt.get(def.id)!;
    const reroutes = rerouteAt.get(def.id)!;
    const at = (end: LinkEndpoint): number | undefined =>
      isRerouteRef(end) ? reroutes.get(end.reroute) : nodes.get(end.node);
    for (const node of Object.values(def.nodes)) {
      const child = subgraphDefIdOf(node.type);
      if (child === undefined || !whole.has(child)) continue;
      used.add(child);
      join(nodes.get(node.id)!, whole.get(child)!);
    }
    for (const link of Object.values(def.links)) {
      const from = at(link.from);
      const to = at(link.to);
      if (from !== undefined && to !== undefined) join(from, to);
    }
    for (const net of Object.values(def.nets)) {
      const source = nodes.get(net.source.node);
      for (const sink of net.sinks) {
        const to = nodes.get(sink.node);
        if (source !== undefined && to !== undefined) join(source, to);
      }
    }
  }
  for (const id of used) {
    const all = whole.get(id)!;
    for (const at of nodeAt.get(id)!.values()) join(at, all);
    for (const at of rerouteAt.get(id)!.values()) join(at, all);
  }
  const parts = new Map<number, PartGraph[]>();
  for (const def of defs) {
    const nodes = nodeAt.get(def.id)!;
    for (const node of Object.values(def.nodes)) {
      if (wanted(def, node)) parts.set(find(nodes.get(node.id)!), []);
    }
  }
  if (parts.size === 0) return [];
  for (const def of defs) {
    const nodes = nodeAt.get(def.id)!;
    const reroutes = rerouteAt.get(def.id)!;
    const at = (end: LinkEndpoint): number | undefined =>
      isRerouteRef(end) ? reroutes.get(end.reroute) : nodes.get(end.node);
    const mine = new Map<
      PartGraph[],
      {
        nodes: NodeData[];
        links: LinkData[];
        nets: NamedNetData[];
        reroutes: RerouteData[];
      }
    >();
    const into = (vertex: number | undefined) => {
      const part = vertex === undefined ? undefined : parts.get(find(vertex));
      if (part === undefined) return undefined;
      let graph = mine.get(part);
      if (graph === undefined) {
        mine.set(
          part,
          (graph = { nodes: [], links: [], nets: [], reroutes: [] }),
        );
        part.push({ id: def.id, ...graph, rest: restOf(def) });
      }
      return graph;
    };
    for (const node of Object.values(def.nodes))
      into(nodes.get(node.id))?.nodes.push(node);
    // A wire with one end missing stays with the end it has.
    for (const link of Object.values(def.links))
      into(at(link.from) ?? at(link.to))?.links.push(link);
    for (const net of Object.values(def.nets))
      into(
        nodes.get(net.source.node) ??
          net.sinks
            .map((sink) => nodes.get(sink.node))
            .find((to) => to !== undefined),
      )?.nets.push(net);
    for (const reroute of Object.values(def.reroutes))
      into(reroutes.get(reroute.id))?.reroutes.push(reroute);
  }
  return [...parts.values()].map((graphs) => ({ graphs }));
}

const sameObjects = (a: readonly unknown[], b: readonly unknown[]): boolean =>
  a.length === b.length && a.every((value, index) => value === b[index]);

/** Whether two parts hold the same node, wire and boundary objects, so nothing in one was edited since the other. */
export function samePart(a: WorkflowPart, b: WorkflowPart): boolean {
  if (a === b) return true;
  return (
    a.graphs.length === b.graphs.length &&
    a.graphs.every((graph, index) => {
      const other = b.graphs[index]!;
      return (
        graph.id === other.id &&
        sameObjects(graph.nodes, other.nodes) &&
        sameObjects(graph.links, other.links) &&
        sameObjects(graph.nets, other.nets) &&
        sameObjects(graph.reroutes, other.reroutes) &&
        sameObjects(graph.rest, other.rest)
      );
    })
  );
}

/** `document` with only the nodes and wires of `parts`. Its root graph stays, empty when no part reaches it. */
export function documentOfParts(
  document: WorkflowDocument,
  parts: readonly WorkflowPart[],
): WorkflowDocument {
  const held = new Map<string, PartGraph[]>();
  for (const part of parts) {
    for (const graph of part.graphs) {
      const all = held.get(graph.id);
      if (all === undefined) held.set(graph.id, [graph]);
      else all.push(graph);
    }
  }
  const byId = <T extends { readonly id: string }>(
    graphs: readonly PartGraph[],
    pick: (graph: PartGraph) => readonly T[],
  ): Record<string, T> =>
    Object.fromEntries(graphs.flatMap(pick).map((entry) => [entry.id, entry]));
  const graphs: Record<string, GraphDef> = {};
  for (const def of Object.values(document.graphs)) {
    const mine = held.get(def.id) ?? [];
    if (mine.length === 0 && def.id !== document.root) continue;
    graphs[def.id] = {
      ...def,
      nodes: byId(mine, (graph) => graph.nodes),
      links: byId(mine, (graph) => graph.links),
      nets: byId(mine, (graph) => graph.nets),
      reroutes: byId(mine, (graph) => graph.reroutes),
    };
  }
  return { ...document, graphs };
}

const subgraphNodesOf = new WeakMap<
  GraphDef["nodes"],
  readonly (readonly [node: string, child: string])[]
>();

/** The nodes of a graph that use another graph, with the graph each uses. */
function subgraphNodes(
  def: GraphDef,
): readonly (readonly [node: string, child: string])[] {
  let found = subgraphNodesOf.get(def.nodes);
  if (found === undefined) {
    const using: (readonly [string, string])[] = [];
    for (const node of Object.values(def.nodes)) {
      const child = subgraphDefIdOf(node.type);
      if (child !== undefined) using.push([node.id, child]);
    }
    subgraphNodesOf.set(def.nodes, (found = using));
  }
  return found;
}

/** A name for the part each node is in, the same for two nodes exactly when they are in one part. */
function partNames(
  graphs: WorkflowDocument["graphs"],
): (graphId: string, nodeId: string) => string {
  const used = new Set<string>();
  for (const def of Object.values(graphs))
    for (const [, child] of subgraphNodes(def))
      if (graphs[child] !== undefined) used.add(child);
  // A graph some node uses is one part with every node that uses it; any other node is in its group of wired nodes, or alone.
  const own = (graphId: string, nodeId: string): string => {
    if (used.has(graphId)) return `graph ${graphId}`;
    const def = graphs[graphId];
    const group =
      def === undefined ? undefined : wireGroupsOf(def).groupOf.get(nodeId);
    return group === undefined
      ? `node ${graphId} ${nodeId}`
      : `group ${graphId} ${group}`;
  };
  const parent = new Map<string, string>();
  const find = (name: string): string => {
    let root = name;
    for (
      let next = parent.get(root);
      next !== undefined;
      next = parent.get(root)
    )
      root = next;
    return root;
  };
  for (const def of Object.values(graphs)) {
    for (const [node, child] of subgraphNodes(def)) {
      if (!used.has(child)) continue;
      const a = find(own(def.id, node));
      const b = find(`graph ${child}`);
      if (a !== b) parent.set(a, b);
    }
  }
  return (graphId, nodeId) => find(own(graphId, nodeId));
}

/** The nodes of a workflow that are in a part an edit changed. */
export interface ChangedParts {
  readonly has: (graphId: string, nodeId: string) => boolean;
}

const partChanges = new WeakMap<
  WorkflowDocument["graphs"],
  WeakMap<WorkflowDocument["graphs"], ChangedParts>
>();

/**
 * Which parts of the workflow differ between two versions of its graphs: a
 * part holding a node that was added, removed or replaced, an end of a wire
 * that was, or a node of a graph whose boundary or name changed. A node
 * outside those parts has the same nodes and wires around it, in every
 * graph a wire can reach from it, as before.
 */
export function changedWorkflowParts(
  before: WorkflowDocument["graphs"],
  after: WorkflowDocument["graphs"],
): ChangedParts {
  let known = partChanges.get(before);
  if (known === undefined) partChanges.set(before, (known = new WeakMap()));
  let found = known.get(after);
  if (found !== undefined) return found;
  const nameOf = partNames(after);
  const changed = new Set<string>();
  const wholeGraph = (graphId: string): void => {
    for (const id of Object.keys(after[graphId]?.nodes ?? {}))
      changed.add(nameOf(graphId, id));
  };
  const usesGraph = (type: string | undefined): void => {
    const child = type === undefined ? undefined : subgraphDefIdOf(type);
    if (child !== undefined) wholeGraph(child);
  };
  for (const def of Object.values(after)) {
    const was = before[def.id];
    // A node that uses a graph reads it, whatever of it changed.
    for (const [node, child] of subgraphNodes(def))
      if (before[child] !== after[child]) changed.add(nameOf(def.id, node));
    if (was === def) continue;
    if (
      was === undefined ||
      restOf(was).some((value, index) => value !== restOf(def)[index])
    ) {
      wholeGraph(def.id);
      continue;
    }
    const wires = wireTouchedNodes(graphWiresOf(was), def);
    if (wires.all) {
      wholeGraph(def.id);
      continue;
    }
    for (const id of wires.nodes)
      if (def.nodes[id] !== undefined) changed.add(nameOf(def.id, id));
    if (was.nodes === def.nodes) continue;
    for (const node of Object.values(def.nodes)) {
      const old = was.nodes[node.id];
      if (old === node) continue;
      changed.add(nameOf(def.id, node.id));
      usesGraph(node.type);
      usesGraph(old?.type);
    }
    for (const old of Object.values(was.nodes))
      if (def.nodes[old.id] === undefined) usesGraph(old.type);
  }
  known.set(
    after,
    (found = {
      has: (graphId, nodeId) => changed.has(nameOf(graphId, nodeId)),
    }),
  );
  return found;
}

/** What one use of a graph can see change, short of the graphs it shows. */
export interface ChangedAroundUses {
  /** Whether the group of wired nodes `nodeId` is in, in `graphId`, holds a changed node or an end of a changed wire. */
  readonly groupChanged: (graphId: string, nodeId: string) => boolean;
  /** Whether some graph gained, lost or retyped a node that uses a graph. */
  readonly usesChanged: boolean;
}

const aroundUses = new WeakMap<
  WorkflowDocument["graphs"],
  WeakMap<WorkflowDocument["graphs"], ChangedAroundUses>
>();

/**
 * A narrower question than `changedWorkflowParts`, for what is seen through
 * one subgraph node: that node's own group of wired nodes, without the
 * other nodes that use the same graph. Their wires reach the graph they
 * share but not one another, so what one use shows of the graph follows
 * the graph itself, the wires around that use, and how many uses there are.
 */
export function changedAroundUses(
  before: WorkflowDocument["graphs"],
  after: WorkflowDocument["graphs"],
): ChangedAroundUses {
  let known = aroundUses.get(before);
  if (known === undefined) aroundUses.set(before, (known = new WeakMap()));
  let found = known.get(after);
  if (found !== undefined) return found;
  const whole = new Set<string>();
  const groups = new Map<string, Set<string>>();
  const nameOf = (def: GraphDef, nodeId: string): string => {
    const group = wireGroupsOf(def).groupOf.get(nodeId);
    return group === undefined ? `node ${nodeId}` : `group ${group}`;
  };
  let usesChanged = Object.keys(before).length !== Object.keys(after).length;
  for (const def of Object.values(after)) {
    const was = before[def.id];
    if (was === def) continue;
    if (
      was === undefined ||
      restOf(was).some((value, index) => value !== restOf(def)[index])
    ) {
      whole.add(def.id);
      usesChanged ||=
        was === undefined ||
        JSON.stringify(subgraphNodes(was)) !==
          JSON.stringify(subgraphNodes(def));
      continue;
    }
    const wires = wireTouchedNodes(graphWiresOf(was), def);
    if (wires.all) whole.add(def.id);
    const changed = new Set<string>();
    for (const id of wires.nodes)
      if (def.nodes[id] !== undefined) changed.add(nameOf(def, id));
    if (was.nodes !== def.nodes) {
      for (const node of Object.values(def.nodes))
        if (was.nodes[node.id] !== node) changed.add(nameOf(def, node.id));
      usesChanged ||=
        JSON.stringify(subgraphNodes(was)) !==
        JSON.stringify(subgraphNodes(def));
    }
    groups.set(def.id, changed);
  }
  known.set(
    after,
    (found = {
      groupChanged: (graphId, nodeId) => {
        const def = after[graphId];
        return (
          def === undefined ||
          whole.has(graphId) ||
          (groups.get(graphId)?.has(nameOf(def, nodeId)) ?? false)
        );
      },
      usesChanged,
    }),
  );
  return found;
}

/** Plain data remembered for one `document.graphs` object so the next edit rebuilds only replaced parts. */
export interface KeptWorkflowParts {
  readonly graphOrder: readonly string[];
  readonly usedGraphs: ReadonlySet<string>;
  readonly parts: readonly WorkflowPart[];
  readonly firstGraphOfPart: readonly string[];
  readonly nodeToPart: ReadonlyMap<string, ReadonlyMap<string, number>>;
  readonly nodeOnly?: boolean;
}

function indexWorkflowParts(
  graphs: WorkflowDocument["graphs"],
  parts: readonly WorkflowPart[],
  wanted: (def: GraphDef, node: NodeData) => boolean,
): KeptWorkflowParts {
  const graphOrder = Object.keys(graphs);
  const usedGraphs = new Set<string>();
  for (const def of Object.values(graphs)) {
    for (const [, child] of subgraphNodes(def))
      if (graphs[child] !== undefined) usedGraphs.add(child);
  }
  const firstGraphOfPart: string[] = [];
  const nodeToPart = new Map<string, Map<string, number>>();
  parts.forEach((part, partIndex) => {
    let firstGraph = part.graphs[0]!.id;
    for (const pg of part.graphs) {
      const def = graphs[pg.id]!;
      if (pg.nodes.some((node) => wanted(def, node))) {
        firstGraph = pg.id;
        break;
      }
    }
    firstGraphOfPart.push(firstGraph);
    for (const pg of part.graphs) {
      let byNode = nodeToPart.get(pg.id);
      if (byNode === undefined) nodeToPart.set(pg.id, (byNode = new Map()));
      for (const node of pg.nodes) byNode.set(node.id, partIndex);
    }
  });
  return { graphOrder, usedGraphs, parts, firstGraphOfPart, nodeToPart };
}

/**
 * Like `workflowPartsWith`, reusing every part object that no replaced graph
 * could have changed. When a replaced graph only replaced existing node objects
 * without changing wires, subgraph references, or which nodes match `wanted`,
 * only the parts holding those nodes are rebuilt.
 */
export function workflowPartsFromPrior(
  document: WorkflowDocument,
  priorGraphs: WorkflowDocument["graphs"] | undefined,
  prior: KeptWorkflowParts | undefined,
  wanted: (def: GraphDef, node: NodeData) => boolean,
): KeptWorkflowParts {
  const graphs = document.graphs;
  if (prior !== undefined && priorGraphs === graphs)
    return { ...prior, nodeOnly: true };
  if (prior === undefined || priorGraphs === undefined) {
    return indexWorkflowParts(
      graphs,
      workflowPartsWith(document, wanted),
      wanted,
    );
  }
  const graphOrder = Object.keys(graphs);
  const sameGraphOrder =
    graphOrder.length === prior.graphOrder.length &&
    graphOrder.every((id, index) => id === prior.graphOrder[index]);
  if (sameGraphOrder) {
    let nodeOnly = true;
    const touchedParts = new Set<number>();
    for (const id of graphOrder) {
      const now = graphs[id]!;
      const was = priorGraphs[id]!;
      if (now === was) continue;
      if (
        (prior.usedGraphs.has(id) && now.boundary !== undefined) ||
        was.links !== now.links ||
        was.nets !== now.nets ||
        was.reroutes !== now.reroutes ||
        !sameObjects(restOf(was), restOf(now))
      ) {
        nodeOnly = false;
        break;
      }
      const wasKeys = Object.keys(was.nodes);
      const nowKeys = Object.keys(now.nodes);
      if (wasKeys.length !== nowKeys.length) {
        nodeOnly = false;
        break;
      }
      const byNode = prior.nodeToPart.get(id);
      for (let i = 0; i < nowKeys.length; i++) {
        const nid = nowKeys[i]!;
        if (nid !== wasKeys[i]) {
          nodeOnly = false;
          break;
        }
        const nowNode = now.nodes[nid]!;
        const wasNode = was.nodes[nid]!;
        if (nowNode === wasNode) continue;
        if (
          nowNode.type !== wasNode.type &&
          (subgraphDefIdOf(nowNode.type) !== subgraphDefIdOf(wasNode.type) ||
            wanted(now, nowNode) !== wanted(was, wasNode))
        ) {
          nodeOnly = false;
          break;
        }
        const partIndex = byNode?.get(nid);
        if (partIndex !== undefined) touchedParts.add(partIndex);
      }
      if (!nodeOnly) break;
    }
    if (nodeOnly) {
      if (touchedParts.size === 0) return { ...prior, nodeOnly: true };
      const parts = prior.parts.map((part, index) =>
        !touchedParts.has(index)
          ? part
          : {
              graphs: part.graphs.map((pg) =>
                graphs[pg.id] === priorGraphs[pg.id]
                  ? pg
                  : {
                      ...pg,
                      nodes: pg.nodes.map(
                        (node) => graphs[pg.id]!.nodes[node.id]!,
                      ),
                    },
              ),
            },
      );
      return { ...prior, parts, nodeOnly: true };
    }
  }

  // Close replaced and removed graphs over subgraph references on both sides;
  // any part outside that closure cannot have gained, lost, or changed a graph.
  const dirty = new Set<string>();
  for (const id of graphOrder)
    if (graphs[id] !== priorGraphs[id]) dirty.add(id);
  for (const id of prior.graphOrder)
    if (graphs[id] !== priorGraphs[id]) dirty.add(id);
  let grew = true;
  while (grew) {
    grew = false;
    for (const side of [priorGraphs, graphs]) {
      for (const [id, def] of Object.entries(side)) {
        for (const [, child] of subgraphNodes(def)) {
          if (side[child] === undefined) continue;
          if (dirty.has(id) && !dirty.has(child)) {
            dirty.add(child);
            grew = true;
          } else if (dirty.has(child) && !dirty.has(id)) {
            dirty.add(id);
            grew = true;
          }
        }
      }
    }
  }
  if (dirty.size >= graphOrder.length) {
    return indexWorkflowParts(
      graphs,
      workflowPartsWith(document, wanted),
      wanted,
    );
  }
  const reused: {
    readonly part: WorkflowPart;
    readonly firstGraph: string;
    readonly order: number;
  }[] = [];
  prior.parts.forEach((part, index) => {
    if (!dirty.has(part.graphs[0]!.id)) {
      reused.push({
        part,
        firstGraph: prior.firstGraphOfPart[index]!,
        order: index,
      });
    }
  });
  const dirtyEntries = Object.entries(graphs).filter(([id]) => dirty.has(id));
  const rebuiltParts =
    dirtyEntries.length === 0
      ? []
      : workflowPartsWith(
          { ...document, graphs: Object.fromEntries(dirtyEntries) },
          wanted,
        );
  if (reused.length === 0)
    return indexWorkflowParts(graphs, rebuiltParts, wanted);
  const rank = new Map(graphOrder.map((id, index) => [id, index]));
  const combined = [
    ...reused,
    ...rebuiltParts.map((part, index) => {
      let firstGraph = part.graphs[0]!.id;
      for (const pg of part.graphs) {
        const def = graphs[pg.id]!;
        if (pg.nodes.some((node) => wanted(def, node))) {
          firstGraph = pg.id;
          break;
        }
      }
      return { part, firstGraph, order: index };
    }),
  ].sort(
    (a, b) =>
      rank.get(a.firstGraph)! - rank.get(b.firstGraph)! || a.order - b.order,
  );
  return indexWorkflowParts(
    graphs,
    combined.map((entry) => entry.part),
    wanted,
  );
}
