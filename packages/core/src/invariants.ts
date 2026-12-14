/**
 * Structural invariant checker. The test oracle for the whole system:
 * every command, migration, and importer must leave documents invariant-clean.
 *
 * Checked invariants:
 *  I1  root graph exists; every node `#def` reference resolves
 *  I2  no recursive subgraph definitions (instance graph is a DAG)
 *  I3  link endpoints reference existing nodes within the same graph def
 *  I4  named nets: source + all sinks reference existing nodes in the same
 *      graph def (nets never cross boundaries by construction of the format,
 *      but node references must still resolve)
 *  I5  at most one driver per input: no input is fed by more than one link or
 *      net sink, and not by both
 *  I6  IDs are unique within their graph def and below their allocation
 *      cursor (nextOrdinal for solo ids, actorCursors[actor] for
 *      actor-suffixed shared-session ids) - the never-reuse guarantee
 *  I7  subgraph boundary items bind to existing inner nodes
 *  I8  view state references only existing graph defs / nodes / reroutes
 *      (warning-level)
 *  I9  reroutes: link endpoints reference existing reroutes in the same graph
 *      def, at most one link drives each reroute, and reroute chains are
 *      acyclic (nets/boundaries cannot reference reroutes by construction)
 *  I12 link/net endpoints inside a group member name persisted members;
 *      stale links cannot recreate sockets removed by explicit compaction
 */

import { diag, type Diagnostic } from "./diagnostics.js";
import {
  boundaryBindingKey,
  isNodeBoundaryBinding,
  regionContractShapeProblems,
  resolveDynamicAddress,
  type BoundaryRouteLeg,
  type GraphDef,
  type LinkData,
  type NodeData,
  type OccurrenceLinkEndpoint,
  type OccurrenceTopology,
  type ParentDeliveryIdentity,
  type RegionContract,
  type WorkflowDocument,
} from "./format/document.js";
import {
  actorCursorOf,
  asNodeId,
  isPortEndpoint,
  isRerouteRef,
  isWidgetTapRef,
  occurrenceKey,
  parseAllocatedId,
  portRefKey,
  sameOccurrenceRef,
  samePortRef,
  type LinkEndpoint,
  type NodeId,
  type OccurrenceRef,
  type PortRef,
} from "./ids.js";
import {
  boundaryOutputCandidates,
  matchBoundaryItem,
} from "./compile/crossing.js";
import { boundaryButtons, boundaryItems } from "./format/document.js";

const SUBGRAPH_PREFIX = "#";

export function subgraphDefIdOf(nodeType: string): string | undefined {
  return nodeType.startsWith(SUBGRAPH_PREFIX) ? nodeType.slice(1) : undefined;
}

/** Resolve a concrete instance path without falling back to a shared definition. */
export function graphAtInstancePath(
  doc: WorkflowDocument,
  path: readonly string[],
): GraphDef | undefined {
  let graph = doc.graphs[doc.root];
  for (const hop of path) {
    const node =
      graph !== undefined && Object.hasOwn(graph.nodes, hop)
        ? graph.nodes[hop]
        : undefined;
    const childId = node && subgraphDefIdOf(node.type);
    graph =
      childId !== undefined && Object.hasOwn(doc.graphs, childId)
        ? doc.graphs[childId]
        : undefined;
  }
  return graph;
}

/** Where a concrete owner passes through a definition; path.length names its terminal node. */
export function occurrenceGraphDepth(
  doc: WorkflowDocument,
  owner: OccurrenceRef,
  graphId: string,
): number | undefined {
  let graph = doc.graphs[doc.root];
  for (let depth = 0; graph !== undefined; depth++) {
    if (graph.id === graphId) return depth;
    const hop = owner.instancePath[depth];
    const node =
      hop !== undefined && Object.hasOwn(graph.nodes, hop)
        ? graph.nodes[hop]
        : undefined;
    const childId = node && subgraphDefIdOf(node.type);
    graph =
      childId !== undefined && Object.hasOwn(doc.graphs, childId)
        ? doc.graphs[childId]
        : undefined;
  }
  return undefined;
}

/**
 * One graph's own findings. They read only the graph and the graphs its subgraph nodes name, so they stand while
 * those are the same objects: after an edit only the graphs it replaced are checked again.
 */
interface CheckedGraphEntry {
  readonly defId: string;
  readonly named: readonly (readonly [string, GraphDef | undefined])[];
  readonly subgraphRefs: readonly string[];
  readonly nodeKeys: ReadonlySet<string>;
  readonly diags: readonly Diagnostic[];
}

const checkedGraphs = new WeakMap<GraphDef, CheckedGraphEntry>();
const recentCheckedGraphs: WeakRef<GraphDef>[] = [];
const checkedGraphViews = new WeakMap<
  object,
  {
    readonly defId: string;
    readonly nodeKeys: ReadonlySet<string>;
    readonly reroutes: GraphDef["reroutes"];
    readonly nets: GraphDef["nets"];
    readonly diags: readonly Diagnostic[];
  }
>();
declare const __DINKSTER_COMPARE_INTERFACES__: boolean;
const comparingChecks =
  typeof __DINKSTER_COMPARE_INTERFACES__ !== "undefined" &&
  __DINKSTER_COMPARE_INTERFACES__;

function rememberCheckedGraph(def: GraphDef, entry: CheckedGraphEntry): void {
  checkedGraphs.set(def, entry);
  if (!recentCheckedGraphs.some((ref) => ref.deref() === def)) {
    if (recentCheckedGraphs.length >= 16) recentCheckedGraphs.shift();
    recentCheckedGraphs.push(new WeakRef(def));
  }
}

function tryIncrementalCleanGraphCheck(
  doc: WorkflowDocument,
  defId: string,
  def: GraphDef,
): CheckedGraphEntry | undefined {
  for (let i = recentCheckedGraphs.length - 1; i >= 0; i--) {
    const was = recentCheckedGraphs[i]!.deref();
    if (was === undefined) {
      recentCheckedGraphs.splice(i, 1);
      continue;
    }
    const wasEntry = checkedGraphs.get(was);
    if (
      wasEntry === undefined ||
      wasEntry.defId !== defId ||
      wasEntry.diags.length > 0
    )
      continue;
    if (
      was.links !== def.links ||
      was.nets !== def.nets ||
      was.reroutes !== def.reroutes ||
      was.boundary !== def.boundary ||
      was.nextOrdinal !== def.nextOrdinal ||
      was.actorCursors !== def.actorCursors
    )
      continue;
    if (!wasEntry.named.every(([id, graph]) => doc.graphs[id] === graph))
      continue;
    const nowKeys = Object.keys(def.nodes);
    if (nowKeys.length !== wasEntry.nodeKeys.size) continue;
    let nodesCompatible = true;
    for (let k = 0; k < nowKeys.length; k++) {
      const key = nowKeys[k]!;
      if (!wasEntry.nodeKeys.has(key)) {
        nodesCompatible = false;
        break;
      }
      const wasNode = was.nodes[key]!;
      const nowNode = def.nodes[key]!;
      if (wasNode === nowNode) continue;
      if (
        nowNode.id !== key ||
        nowNode.type !== wasNode.type ||
        nowNode.dynamic !== wasNode.dynamic ||
        nowNode.region !== undefined ||
        wasNode.region !== undefined
      ) {
        nodesCompatible = false;
        break;
      }
    }
    if (!nodesCompatible) continue;
    return wasEntry;
  }
  return undefined;
}

export function checkDocument(doc: WorkflowDocument): readonly Diagnostic[] {
  const diags: Diagnostic[] = [];

  // I1: root exists
  if (!doc.graphs[doc.root]) {
    diags.push(
      diag(
        "error",
        "invariant",
        "doc.root.missing",
        `root graph '${doc.root}' not found`,
      ),
    );
    return diags; // nothing else is meaningful
  }

  const graphEntries = new Map<string, CheckedGraphEntry>();
  for (const [defId, def] of Object.entries(doc.graphs)) {
    const known = checkedGraphs.get(def);
    if (
      known !== undefined &&
      known.defId === defId &&
      known.named.every(([id, graph]) => doc.graphs[id] === graph)
    ) {
      if (comparingChecks) {
        const fresh: Diagnostic[] = [];
        checkGraphDef(doc, defId, def, fresh);
        if (JSON.stringify(fresh) !== JSON.stringify(known.diags))
          throw new Error(
            `Kept checks of graph '${defId}' differ from fresh ones: a graph was edited in place`,
          );
      }
      graphEntries.set(defId, known);
      diags.push(...known.diags);
      continue;
    }
    const incremental = tryIncrementalCleanGraphCheck(doc, defId, def);
    if (incremental !== undefined) {
      rememberCheckedGraph(def, incremental);
      graphEntries.set(defId, incremental);
      if (comparingChecks) {
        const fresh: Diagnostic[] = [];
        checkGraphDef(doc, defId, def, fresh);
        if (JSON.stringify(fresh) !== JSON.stringify(incremental.diags)) {
          throw new Error(
            `Incremental checks of graph '${defId}' differ from fresh ones`,
          );
        }
      }
      continue;
    }
    const own: Diagnostic[] = [];
    checkGraphDef(doc, defId, def, own);
    const subgraphRefs: string[] = [];
    const namedSet = new Set<string>();
    for (const node of Object.values(def.nodes)) {
      const ref = subgraphDefIdOf(node.type);
      if (ref !== undefined) {
        subgraphRefs.push(ref);
        namedSet.add(ref);
      }
    }
    const entry: CheckedGraphEntry = {
      defId,
      named: [...namedSet].map((id) => [id, doc.graphs[id]] as const),
      subgraphRefs,
      nodeKeys: new Set(Object.keys(def.nodes)),
      diags: own,
    };
    rememberCheckedGraph(def, entry);
    graphEntries.set(defId, entry);
    diags.push(...own);
  }

  checkNoRecursion(doc, diags, graphEntries);
  checkOccurrenceTopologies(doc, diags);
  checkViewState(doc, diags, graphEntries);
  return diags;
}

/** Validate one derived graph with the same structural topology rules as a document graph. */
export function checkGraphTopology(
  doc: WorkflowDocument,
  def: GraphDef,
): readonly Diagnostic[] {
  const diags: Diagnostic[] = [];
  checkGraphDef(doc, def.id, def, diags);
  return diags;
}

interface ResolvedOccurrenceHop {
  readonly ref: OccurrenceRef;
  readonly parentGraphId: string;
  readonly bodyGraphId: string;
  readonly node: NodeData;
}

function resolveOccurrenceChain(
  doc: WorkflowDocument,
  owner: OccurrenceRef,
): readonly ResolvedOccurrenceHop[] | undefined {
  const segments = [...owner.instancePath, owner.node];
  const chain: ResolvedOccurrenceHop[] = [];
  let graphId: string = doc.root;
  for (let index = 0; index < segments.length; index++) {
    const graph = doc.graphs[graphId];
    const node = graph?.nodes[segments[index]!];
    const bodyGraphId =
      node === undefined ? undefined : subgraphDefIdOf(node.type);
    if (
      node === undefined ||
      bodyGraphId === undefined ||
      doc.graphs[bodyGraphId] === undefined
    )
      return undefined;
    chain.push({
      ref: {
        instancePath: segments.slice(0, index),
        node: segments[index]!,
      },
      parentGraphId: graphId,
      bodyGraphId,
      node,
    });
    graphId = bodyGraphId;
  }
  return chain;
}

const containsNul = (value: string): boolean => value.includes("\u0000");

function endpointIdentityContainsNul(endpoint: LinkEndpoint): boolean {
  if (isRerouteRef(endpoint)) return containsNul(endpoint.reroute);
  if (isWidgetTapRef(endpoint))
    return containsNul(endpoint.node) || containsNul(endpoint.tap);
  return containsNul(endpoint.node) || containsNul(endpoint.port);
}

function occurrenceRefContainsNul(ref: OccurrenceRef): boolean {
  return containsNul(ref.node) || ref.instancePath.some(containsNul);
}

function routeContainsNul(route: readonly BoundaryRouteLeg[]): boolean {
  return route.some(
    (leg) =>
      containsNul(leg.graph) ||
      containsNul(leg.boundaryId) ||
      (isNodeBoundaryBinding(leg.binding) &&
        (containsNul(leg.binding.node) ||
          (leg.binding.kind === "widgetTap"
            ? containsNul(leg.binding.tap)
            : containsNul(leg.binding.port) ||
              (leg.binding.viaReroute !== undefined &&
                containsNul(leg.binding.viaReroute))))),
  );
}

function occurrenceEndpointContainsNul(
  endpoint: OccurrenceLinkEndpoint,
): boolean {
  return endpoint.kind === "body"
    ? endpointIdentityContainsNul(endpoint.endpoint)
    : occurrenceRefContainsNul(endpoint.occurrence) ||
        containsNul(endpoint.address.port) ||
        routeContainsNul(endpoint.route);
}

function parentDeliveryContainsNul(delivery: ParentDeliveryIdentity): boolean {
  return (
    containsNul(delivery.graph) ||
    (delivery.kind === "link"
      ? containsNul(delivery.linkId)
      : containsNul(delivery.netId) || endpointIdentityContainsNul(delivery.to))
  );
}

function topologyIdentityContainsNul(
  key: string,
  topology: OccurrenceTopology,
): boolean {
  if (
    containsNul(key) ||
    occurrenceRefContainsNul(topology.owner) ||
    containsNul(topology.bodyGraph)
  )
    return true;
  for (const [linkKey, link] of Object.entries(topology.links)) {
    if (
      containsNul(linkKey) ||
      containsNul(link.id) ||
      occurrenceEndpointContainsNul(link.from) ||
      occurrenceEndpointContainsNul(link.to)
    )
      return true;
  }
  return (topology.suppressedDeliveries ?? []).some((suppression) => {
    if (suppression.kind === "link") return containsNul(suppression.linkId);
    if (suppression.kind === "netSink")
      return (
        containsNul(suppression.netId) ||
        endpointIdentityContainsNul(suppression.to)
      );
    return (
      parentDeliveryContainsNul(suppression.delivery) ||
      routeContainsNul(suppression.route)
    );
  });
}

/** Structural closure only: each leg must be the one binding its owner hop's address selects. */
export function routeMatchesOwnerChain(
  doc: Pick<WorkflowDocument, "graphs">,
  chain: readonly ResolvedOccurrenceHop[],
  startIndex: number,
  side: "from" | "to",
  initialAddress: { readonly port: string },
  route: readonly BoundaryRouteLeg[],
): boolean {
  if (route.length !== chain.length - startIndex) return false;
  let address = initialAddress;
  for (let offset = 0; offset < route.length; offset++) {
    const ownerHop = chain[startIndex + offset]!;
    const graph = doc.graphs[ownerHop.bodyGraphId]!;
    const leg = route[offset]!;
    if (leg.graph !== graph.id) return false;
    const items =
      side === "from"
        ? boundaryOutputCandidates(graph.boundary)
        : boundaryItems(graph.boundary, "inputs");
    const match = matchBoundaryItem(items ?? [], address);
    if (!match.ok || match.item.id !== leg.boundaryId) return false;
    const item = match.item;
    const bindings =
      side === "from" ? [item.binds] : [item.binds, ...(item.alsoBinds ?? [])];
    const bindingMatches = bindings.filter(
      (binding) =>
        boundaryBindingKey(binding) === boundaryBindingKey(leg.binding),
    );
    if (bindingMatches.length !== 1) return false;
    const binding = bindingMatches[0]!;
    if (binding.kind === "unbound")
      return (
        side === "from" &&
        offset + 1 === route.length &&
        binding.viaReroute !== undefined &&
        graph.reroutes[binding.viaReroute] !== undefined
      );
    if (!isNodeBoundaryBinding(binding)) return false;
    if (
      binding.viaReroute !== undefined &&
      (offset + 1 !== route.length ||
        graph.reroutes[binding.viaReroute] === undefined)
    )
      return false;
    const targetNode = graph.nodes[binding.node];
    if (
      targetNode === undefined ||
      (binding.kind !== "widgetTap" &&
        resolveDynamicAddress(binding, targetNode.dynamic).kind === "missing")
    )
      return false;
    if (offset + 1 < route.length) {
      const nextHop = chain[startIndex + offset + 1]!;
      if (binding.kind === "widgetTap" || binding.node !== nextHop.ref.node)
        return false;
      address = {
        port:
          binding.kind === "construct"
            ? `${binding.port}${address.port.slice(item.id.length)}`
            : binding.port,
      };
    }
  }
  return true;
}

function checkOccurrenceBodyEndpoint(
  def: GraphDef,
  endpoint: LinkEndpoint,
  side: "from" | "to",
  where: string,
  diags: Diagnostic[],
): void {
  const dangling = (message: string) =>
    diags.push(
      diag(
        "error",
        "invariant",
        "doc.occurrenceTopology.endpointDangling",
        `${where}: ${message}`,
      ),
    );
  if (isRerouteRef(endpoint)) {
    if (def.reroutes[endpoint.reroute] === undefined)
      dangling(`missing reroute '${endpoint.reroute}'`);
    return;
  }
  if (isWidgetTapRef(endpoint)) {
    if (def.nodes[endpoint.node] === undefined)
      dangling(`missing tap node '${endpoint.node}'`);
    else if (side === "to")
      dangling(`widget tap '${endpoint.node}.${endpoint.tap}' cannot consume`);
    return;
  }
  const node = def.nodes[endpoint.node];
  if (node === undefined) {
    dangling(`missing node '${endpoint.node}'`);
  } else if (resolveDynamicAddress(endpoint, node.dynamic).kind === "missing") {
    diags.push(
      diag(
        "error",
        "invariant",
        "doc.dynamic.memberMissing",
        `${where}: references an unmaterialized dynamic member on '${endpoint.node}.${endpoint.port}'`,
      ),
    );
  }
}

function projectedDeliveryEndpoints(
  doc: WorkflowDocument,
  delivery: ParentDeliveryIdentity,
):
  | readonly { readonly side: "from" | "to"; readonly endpoint: PortRef }[]
  | undefined {
  const def = doc.graphs[delivery.graph];
  if (def === undefined) return undefined;
  if (delivery.kind === "link") {
    const link = def.links[delivery.linkId];
    if (link === undefined) return undefined;
    const endpoints: { side: "from" | "to"; endpoint: PortRef }[] = [];
    if (isPortEndpoint(link.from))
      endpoints.push({ side: "from", endpoint: link.from });
    if (isPortEndpoint(link.to))
      endpoints.push({ side: "to", endpoint: link.to });
    return endpoints;
  }
  const net = def.nets[delivery.netId];
  if (
    net === undefined ||
    !net.sinks.some((sink) => samePortRef(sink, delivery.to))
  )
    return undefined;
  return [
    { side: "from", endpoint: net.source },
    { side: "to", endpoint: delivery.to },
  ];
}

function checkOccurrenceTopologies(
  doc: WorkflowDocument,
  diags: Diagnostic[],
): void {
  for (const [key, state] of Object.entries(doc.occurrenceListCounts ?? {})) {
    const graph = graphAtInstancePath(doc, state.owner.instancePath);
    if (
      key !== occurrenceKey(state.owner) ||
      state.owner.instancePath.length === 0 ||
      graph?.id !== state.graphId ||
      graph.nodes[state.owner.node] === undefined
    ) {
      diags.push(
        diag(
          "error",
          "invariant",
          "doc.occurrenceListCounts.ownerInvalid",
          `stored list counts ${JSON.stringify(key)} do not resolve to their node occurrence`,
        ),
      );
    }
  }
  for (const [key, topology] of Object.entries(
    doc.occurrenceTopologies ?? {},
  )) {
    const where = `[occurrence topology ${JSON.stringify(key)}]`;
    if (occurrenceKey(topology.owner) !== key) {
      diags.push(
        diag(
          "error",
          "invariant",
          "doc.occurrenceTopology.keyMismatch",
          `${where} key does not equal occurrenceKey(owner)`,
        ),
      );
    }
    const chain = resolveOccurrenceChain(doc, topology.owner);
    if (chain === undefined) {
      diags.push(
        diag(
          "error",
          "invariant",
          "doc.occurrenceTopology.ownerMissing",
          `${where} owner path does not resolve through subgraph occurrences`,
        ),
      );
      continue;
    }
    if (chain[chain.length - 1]!.bodyGraphId !== topology.bodyGraph) {
      diags.push(
        diag(
          "error",
          "invariant",
          "doc.occurrenceTopology.bodyMismatch",
          `${where} bodyGraph '${topology.bodyGraph}' does not match owner body '${chain[chain.length - 1]!.bodyGraphId}'`,
        ),
      );
      continue;
    }
    const definition = doc.graphs[topology.bodyGraph]!;
    const body = {
      ...definition,
      reroutes: { ...definition.reroutes, ...topology.reroutes },
    };
    for (const [id, reroute] of Object.entries(topology.reroutes ?? {})) {
      const parsed = parseAllocatedId(id);
      const cursor =
        parsed?.actor === undefined
          ? topology.nextOrdinal
          : actorCursorOf(topology.actorCursors, parsed.actor);
      if (
        id !== reroute.id ||
        containsNul(id) ||
        definition.reroutes[id] !== undefined ||
        definition.nodes[id] !== undefined ||
        (parsed !== undefined && parsed.ordinal >= cursor)
      ) {
        diags.push(
          diag(
            "error",
            "invariant",
            "doc.occurrenceTopology.rerouteIdentity",
            `${where} has an invalid or colliding junction '${id}'`,
          ),
        );
      }
    }
    if (topologyIdentityContainsNul(key, topology)) {
      diags.push(
        diag(
          "error",
          "invariant",
          "doc.occurrenceTopology.projectedId",
          `${where} persists a NUL-projected identity`,
        ),
      );
    }

    const seenLinkIds = new Set<string>();
    for (const [linkKey, link] of Object.entries(topology.links)) {
      if (linkKey !== link.id) {
        diags.push(
          diag(
            "error",
            "invariant",
            "doc.occurrenceTopology.linkKeyMismatch",
            `${where} link key '${linkKey}' != id '${link.id}'`,
          ),
        );
      }
      if (seenLinkIds.has(link.id)) {
        diags.push(
          diag(
            "error",
            "invariant",
            "doc.occurrenceTopology.linkDuplicate",
            `${where} duplicate local link id '${link.id}'`,
          ),
        );
      }
      seenLinkIds.add(link.id);
      const parsed = parseAllocatedId(link.id);
      if (parsed !== undefined) {
        const cursor =
          parsed.actor === undefined
            ? topology.nextOrdinal
            : actorCursorOf(topology.actorCursors, parsed.actor);
        if (parsed.ordinal >= cursor) {
          diags.push(
            diag(
              "error",
              "invariant",
              "doc.occurrenceTopology.idAboveCursor",
              `${where} link id '${link.id}' is at or above its allocator cursor ${cursor}`,
            ),
          );
        }
      }

      for (const [side, endpoint] of [
        ["from", link.from],
        ["to", link.to],
      ] as const) {
        if (endpoint.kind === "body") {
          if (
            side === "from" &&
            isPortEndpoint(endpoint.endpoint) &&
            endpoint.endpoint.node === "$region" &&
            endpoint.endpoint.port === "index"
          )
            continue;
          if (
            side === "to" &&
            isPortEndpoint(endpoint.endpoint) &&
            endpoint.endpoint.node === "$region" &&
            endpoint.endpoint.port === "until" &&
            chain[chain.length - 1]!.node.region?.kind === "repeat"
          )
            continue;
          checkOccurrenceBodyEndpoint(
            body,
            endpoint.endpoint,
            side,
            `${where} link '${link.id}' ${side}`,
            diags,
          );
          continue;
        }
        const startIndex = chain.findIndex((hop) =>
          sameOccurrenceRef(hop.ref, endpoint.occurrence),
        );
        if (startIndex < 0) {
          diags.push(
            diag(
              "error",
              "invariant",
              "doc.occurrenceTopology.boundaryOccurrence",
              `${where} link '${link.id}' ${side} boundary occurrence is not owner or ancestor`,
            ),
          );
        } else if (
          !routeMatchesOwnerChain(
            doc,
            chain,
            startIndex,
            side,
            endpoint.address,
            endpoint.route,
          )
        ) {
          diags.push(
            diag(
              "error",
              "invariant",
              "doc.occurrenceTopology.routeInvalid",
              `${where} link '${link.id}' ${side} boundary route is stale or does not reach bodyGraph`,
            ),
          );
        }
      }
    }

    for (const suppression of topology.suppressedDeliveries ?? []) {
      if (suppression.kind === "link") {
        // Shared-link tombstones are intentionally valid after deletion:
        // graph link ids are never reused, so they cannot hide a new link.
        continue;
      }
      if (suppression.kind === "netSink") {
        const net = body.nets[suppression.netId];
        if (
          net === undefined ||
          !net.sinks.some((sink) => samePortRef(sink, suppression.to))
        ) {
          diags.push(
            diag(
              "error",
              "invariant",
              "doc.occurrenceTopology.suppressionDangling",
              `${where} net-sink suppression does not name a current body delivery`,
            ),
          );
        }
        continue;
      }
      const endpoints = projectedDeliveryEndpoints(doc, suppression.delivery);
      const matches =
        endpoints?.filter(({ side, endpoint }) => {
          const startIndex = chain.findIndex(
            (hop) =>
              hop.parentGraphId === suppression.delivery.graph &&
              hop.ref.node === endpoint.node,
          );
          return (
            startIndex >= 0 &&
            routeMatchesOwnerChain(
              doc,
              chain,
              startIndex,
              side,
              endpoint,
              suppression.route,
            )
          );
        }) ?? [];
      if (matches.length !== 1) {
        diags.push(
          diag(
            "error",
            "invariant",
            endpoints === undefined
              ? "doc.occurrenceTopology.suppressionDangling"
              : "doc.occurrenceTopology.routeInvalid",
            `${where} projected-leg suppression does not identify one current parent delivery route`,
          ),
        );
      }
    }
  }
}

function checkGraphDef(
  doc: WorkflowDocument,
  defId: string,
  def: GraphDef,
  diags: Diagnostic[],
) {
  const where = (msg: string) => `[${defId}] ${msg}`;

  // I6: record ids and check allocation cursors. Canonical solo ids
  // (`n5`) check against nextOrdinal; canonical actor-suffixed ids
  // (`n5-<actor>`, shared sessions) check against that actor's own cursor
  // in actorCursors - an id at/above its cursor could be reminted.
  // Non-canonical lookalikes pass free: they were not allocator-minted and
  // cannot collide with minted ids (parseAllocatedId's discipline).
  const seen = new Set<string>();
  const checkId = (id: string, kind: string) => {
    if (seen.has(id)) {
      diags.push(
        diag(
          "error",
          "invariant",
          "doc.id.duplicate",
          where(`duplicate ${kind} id '${id}'`),
        ),
      );
    }
    seen.add(id);
    checkCursor(id, kind);
  };
  // Allocation-cursor gate: a canonical id at/above its cursor is corruption.
  const checkCursor = (id: string, kind: string) => {
    const parsed = parseAllocatedId(id);
    if (!parsed) return;
    if (parsed.actor === undefined) {
      if (parsed.ordinal >= def.nextOrdinal) {
        diags.push(
          diag(
            "error",
            "invariant",
            "doc.id.aboveCursor",
            where(`${kind} id '${id}' >= nextOrdinal ${def.nextOrdinal}`),
          ),
        );
      }
    } else {
      const cursor = actorCursorOf(def.actorCursors, parsed.actor);
      if (parsed.ordinal >= cursor) {
        diags.push(
          diag(
            "error",
            "invariant",
            "doc.id.aboveCursor",
            where(
              `${kind} id '${id}' >= actor cursor ${cursor} for actor '${parsed.actor}'`,
            ),
          ),
        );
      }
    }
  };

  for (const [key, node] of Object.entries(def.nodes)) {
    if (key !== node.id) {
      diags.push(
        diag(
          "error",
          "invariant",
          "doc.node.keyMismatch",
          where(`node key '${key}' != id '${node.id}'`),
        ),
      );
    }
    checkId(node.id, "node");
    // I1: subgraph references resolve
    const ref = subgraphDefIdOf(node.type);
    if (ref !== undefined && !doc.graphs[ref]) {
      diags.push(
        diag(
          "error",
          "invariant",
          "doc.subgraph.dangling",
          where(`node '${node.id}' references missing definition '${ref}'`),
          {
            anchor: {
              occurrence: { instancePath: [], node: asNodeId(node.id) },
            },
          },
        ),
      );
    }
    if (node.region !== undefined)
      checkRegion(doc, defId, node, node.region, diags);
  }

  // I9: reroute key/id consistency + id allocation
  for (const [key, reroute] of Object.entries(def.reroutes)) {
    if (key !== reroute.id) {
      diags.push(
        diag(
          "error",
          "invariant",
          "doc.reroute.keyMismatch",
          where(`reroute key '${key}' != id '${reroute.id}'`),
        ),
      );
    }
    checkId(reroute.id, "reroute");
  }

  const nodeExists = (n: NodeId) => def.nodes[n] !== undefined;
  const drivenInputs = new Map<string, string>(); // portRefKey -> driver description
  // rerouteId -> first driving link; doubles as the driver index for the
  // acyclicity walk below (one pass over links, never O(R x L) rescans).
  const drivenReroutes = new Map<string, LinkData>();

  const checkEndpoint = (p: LinkEndpoint, what: string, code: string) => {
    if (isRerouteRef(p)) {
      if (!def.reroutes[p.reroute]) {
        diags.push(
          diag(
            "error",
            "invariant",
            code,
            where(`${what} references missing reroute '${p.reroute}'`),
          ),
        );
        return false;
      }
      return true;
    }
    if (isWidgetTapRef(p)) {
      if (!nodeExists(p.node)) {
        diags.push(
          diag(
            "error",
            "invariant",
            code,
            where(`${what} references missing node '${p.node}'`),
          ),
        );
        return false;
      }
      return true;
    }
    if (!nodeExists(p.node)) {
      diags.push(
        diag(
          "error",
          "invariant",
          code,
          where(`${what} references missing node '${p.node}'`),
        ),
      );
      return false;
    }
    if (
      resolveDynamicAddress(p, def.nodes[p.node]?.dynamic).kind === "missing"
    ) {
      diags.push(
        diag(
          "error",
          "invariant",
          "doc.dynamic.memberMissing",
          where(
            `${what} references an unmaterialized dynamic member on '${p.node}.${p.port}'`,
          ),
        ),
      );
      return false;
    }
    return true;
  };

  const claimInput = (p: PortRef, driver: string) => {
    const key = portRefKey(p);
    const existing = drivenInputs.get(key);
    if (existing !== undefined) {
      diags.push(
        diag(
          "error",
          "invariant",
          "doc.input.multiDriver",
          where(
            `input ${p.node}.${p.port} driven by both ${existing} and ${driver}`,
          ),
        ),
      );
    } else {
      drivenInputs.set(key, driver);
    }
  };

  // I3 + I5 + I9: links
  for (const [key, link] of Object.entries(def.links)) {
    if (key !== link.id) {
      diags.push(
        diag(
          "error",
          "invariant",
          "doc.link.keyMismatch",
          where(`link key '${key}' != id '${link.id}'`),
        ),
      );
    }
    checkId(link.id, "link");
    checkEndpoint(link.from, `link '${link.id}' source`, "doc.link.dangling");
    if (
      checkEndpoint(link.to, `link '${link.id}' target`, "doc.link.dangling")
    ) {
      if (isWidgetTapRef(link.to)) {
        diags.push(
          diag(
            "error",
            "invariant",
            "doc.link.tapTarget",
            where(
              `link '${link.id}' targets widget tap '${link.to.node}.${link.to.tap}' (taps cannot consume)`,
            ),
          ),
        );
      } else if (isRerouteRef(link.to)) {
        // I9: at most one driver per reroute
        const existing = drivenReroutes.get(link.to.reroute);
        if (existing !== undefined) {
          diags.push(
            diag(
              "error",
              "invariant",
              "doc.reroute.multiDriver",
              where(
                `reroute '${link.to.reroute}' driven by both link '${existing.id}' and link '${link.id}'`,
              ),
            ),
          );
        } else {
          drivenReroutes.set(link.to.reroute, link);
        }
      } else {
        claimInput(link.to, `link '${link.id}'`);
      }
    }
  }

  // I9: reroute driver chains are acyclic. A tap depends on its input
  // driver, so the walk follows all persisted aliases.
  {
    const state = new Map<string, "visiting" | "done">();
    const follow = (from: LinkEndpoint) => {
      if (isRerouteRef(from)) visit(`r:${from.reroute}`);
      else if (isWidgetTapRef(from))
        visit(`t:${portRefKey({ node: from.node, port: from.tap })}`);
    };
    const visit = (key: string) => {
      const s = state.get(key);
      if (s === "done") return;
      if (s === "visiting") {
        const [kind, id] = [key.slice(0, 1), key.slice(2)];
        diags.push(
          kind === "r"
            ? diag(
                "error",
                "invariant",
                "doc.reroute.cycle",
                where(`reroute chain through '${id}' forms a cycle`),
              )
            : diag(
                "error",
                "invariant",
                "doc.tap.cycle",
                where(`widget tap chain through '${id}' forms a cycle`),
              ),
        );
        state.set(key, "done");
        return;
      }
      state.set(key, "visiting");
      if (key.startsWith("r:")) {
        const driver = drivenReroutes.get(key.slice(2));
        if (driver) follow(driver.from);
      } else {
        const inputKey = key.slice(2);
        const link = Object.values(def.links).find(
          (candidate) =>
            !isRerouteRef(candidate.to) &&
            !isWidgetTapRef(candidate.to) &&
            portRefKey(candidate.to) === inputKey,
        );
        if (link) follow(link.from);
        else {
          const net = Object.values(def.nets).find((candidate) =>
            candidate.sinks.some((sink) => portRefKey(sink) === inputKey),
          );
          if (net) follow(net.source);
        }
      }
      if (state.get(key) === "visiting") state.set(key, "done");
    };
    for (const id of Object.keys(def.reroutes)) visit(`r:${id}`);
    for (const link of Object.values(def.links))
      if (isWidgetTapRef(link.from)) follow(link.from);
  }

  // I4 + I5: nets
  for (const [key, net] of Object.entries(def.nets)) {
    if (key !== net.id) {
      diags.push(
        diag(
          "error",
          "invariant",
          "doc.net.keyMismatch",
          where(`net key '${key}' != id '${net.id}'`),
        ),
      );
    }
    checkId(net.id, "net");
    checkEndpoint(net.source, `net '${net.name}' source`, "doc.net.dangling");
    for (const sink of net.sinks) {
      if (checkEndpoint(sink, `net '${net.name}' sink`, "doc.net.dangling")) {
        claimInput(sink, `net '${net.name}'`);
      }
    }
  }

  // I7: boundary bindings
  if (def.boundary) {
    const boundaryIds = new Set<string>();
    const boundaryReroutes = new Set<string>();
    for (const button of boundaryButtons(def.boundary)) {
      if (boundaryIds.has(button.id))
        diags.push(
          diag(
            "error",
            "invariant",
            "doc.boundary.duplicateId",
            where(`duplicate boundary id '${button.id}'`),
          ),
        );
      boundaryIds.add(button.id);
    }
    for (const side of ["inputs", "outputs"] as const) {
      for (const item of boundaryItems(def.boundary, side)) {
        if (boundaryIds.has(item.id)) {
          diags.push(
            diag(
              "error",
              "invariant",
              "doc.boundary.duplicateId",
              where(`duplicate boundary id '${item.id}'`),
            ),
          );
        }
        boundaryIds.add(item.id);
        if (
          item.wireHidden !== undefined &&
          !(
            side === "inputs" &&
            (item.binds.kind === "construct" ||
              (item.binds.kind === "port" && item.promoted === true))
          )
        ) {
          diags.push(
            diag(
              "error",
              "invariant",
              "doc.boundary.wireHidden",
              where(
                `boundary '${item.id}' hides its wire but is not shown as a field on the subgraph node`,
              ),
            ),
          );
        }
        if (
          item.limits !== undefined &&
          !(side === "inputs" && item.promoted === true)
        ) {
          diags.push(
            diag(
              "error",
              "invariant",
              "doc.boundary.limits",
              where(
                `boundary '${item.id}' has limits but is not a field on the subgraph node`,
              ),
            ),
          );
        }
        if (
          item.limits?.min !== undefined &&
          item.limits.max !== undefined &&
          item.limits.min > item.limits.max
        ) {
          diags.push(
            diag(
              "error",
              "invariant",
              "doc.boundary.limits",
              where(
                `boundary '${item.id}' has a lowest limit above its highest`,
              ),
            ),
          );
        }
        for (const b of [item.binds, ...(item.alsoBinds ?? [])]) {
          if (b.kind === "unbound") {
            if (
              b.fromInput !== undefined &&
              (side !== "outputs" ||
                !boundaryItems(def.boundary, "inputs").some(
                  (input) => input.id === b.fromInput,
                ))
            )
              diags.push(
                diag(
                  "error",
                  "invariant",
                  "doc.boundary.missingInput",
                  where(`boundary '${item.id}' passes through a missing input`),
                ),
              );
            if (item.alsoBinds !== undefined || item.promoted !== undefined)
              diags.push(
                diag(
                  "error",
                  "invariant",
                  "doc.boundary.unbound",
                  where(
                    `unattached boundary '${item.id}' cannot fan out or promote a widget`,
                  ),
                ),
              );
            if (
              b.viaReroute !== undefined &&
              (def.reroutes[b.viaReroute] === undefined ||
                (side === "inputs" &&
                  (drivenReroutes.has(b.viaReroute) ||
                    boundaryReroutes.has(b.viaReroute))))
            )
              diags.push(
                diag(
                  "error",
                  "invariant",
                  "doc.boundary.rerouteInvalid",
                  where(
                    `boundary '${item.id}' has an invalid junction attachment`,
                  ),
                ),
              );
            if (side === "inputs" && b.viaReroute !== undefined)
              boundaryReroutes.add(b.viaReroute);
            continue;
          }
          if (b.viaReroute !== undefined) {
            if (
              def.reroutes[b.viaReroute] === undefined ||
              (side === "inputs" &&
                (b.kind !== "port" ||
                  drivenReroutes.has(b.viaReroute) ||
                  boundaryReroutes.has(b.viaReroute)))
            ) {
              diags.push(
                diag(
                  "error",
                  "invariant",
                  "doc.boundary.rerouteInvalid",
                  where(
                    `boundary '${item.id}' has an invalid or multiply driven junction attachment`,
                  ),
                ),
              );
            }
            if (side === "inputs") boundaryReroutes.add(b.viaReroute);
          }
          if (isNodeBoundaryBinding(b) && !nodeExists(b.node)) {
            diags.push(
              diag(
                "warning",
                "invariant",
                "doc.boundary.dangling",
                where(
                  `boundary ${side.slice(0, -1)} '${item.id}' binds missing node '${b.node}'`,
                ),
                { refs: [{ graphId: def.id, portId: item.id }] },
              ),
            );
          }
        }
      }
    }
  }
}

function checkRegion(
  doc: WorkflowDocument,
  graphId: string,
  node: NodeData,
  region: RegionContract,
  diags: Diagnostic[],
): void {
  const shapeProblems = regionContractShapeProblems(region);
  if (shapeProblems.length > 0) {
    for (const problem of shapeProblems) {
      diags.push(
        diag(
          "error",
          "invariant",
          "doc.region.shapeInvalid",
          `[${graphId}] region '${node.id}'${problem.field}: ${problem.message}`,
          {
            refs: [{ graphId, nodeId: node.id as string }],
          },
        ),
      );
    }
    return;
  }
  const ref = subgraphDefIdOf(node.type);
  const body = ref === undefined ? undefined : doc.graphs[ref];
  const report = (
    severity: "error" | "warning",
    code: string,
    message: string,
    portId?: string,
    direction?: "input" | "output",
  ) => {
    diags.push(
      diag(
        severity,
        "invariant",
        code,
        `[${graphId}] region '${node.id}': ${message}`,
        {
          refs: [
            {
              graphId,
              nodeId: node.id as string,
              ...(portId !== undefined && direction !== undefined
                ? { portId, direction }
                : {}),
            },
          ],
        },
      ),
    );
  };

  if (ref === undefined) {
    report(
      "error",
      "doc.region.notSubgraph",
      `region contract requires a subgraph occurrence, got '${node.type}'`,
    );
    return;
  }
  if (!body?.boundary) {
    // The ordinary dangling-subgraph invariant reports a missing body. This
    // diagnostic covers a present definition without an instance boundary.
    if (body !== undefined)
      report(
        "error",
        "doc.region.boundaryMissing",
        `body definition '${ref}' has no boundary`,
      );
    return;
  }

  const inputIds = new Set(
    boundaryItems(body.boundary, "inputs").map((item) => item.id as string),
  );
  const outputIds = new Set(
    boundaryItems(body.boundary, "outputs").map((item) => item.id as string),
  );
  const elements = new Set(region.elementPorts ?? []);
  const states = new Set(region.statePorts ?? []);
  const outputRoles = region.outputRoles ?? {};
  const hasInput = (id: string): boolean =>
    Object.prototype.hasOwnProperty.call(node.values, id) ||
    Object.values(doc.graphs[graphId]!.links).some(
      (link) =>
        !isRerouteRef(link.to) &&
        !isWidgetTapRef(link.to) &&
        link.to.node === node.id &&
        link.to.port === id,
    ) ||
    Object.values(doc.graphs[graphId]!.nets).some((net) =>
      net.sinks.some((sink) => sink.node === node.id && sink.port === id),
    ) ||
    boundaryItems(doc.graphs[graphId]!.boundary, "inputs").some((item) =>
      [item.binds, ...(item.alsoBinds ?? [])].some(
        (binding) =>
          binding.kind === "port" &&
          binding.node === node.id &&
          binding.port === id,
      ),
    );

  for (const id of elements) {
    const match = matchBoundaryItem(boundaryItems(body.boundary, "inputs"), {
      port: id,
    });
    if (
      !match.ok ||
      (match.item.binds.kind === "construct" &&
        (region.kind !== "repeat" || id === match.item.id))
    )
      report(
        "error",
        "doc.region.elementPortUndeclared",
        `element port '${id}' is not a boundary input`,
        id,
        "input",
      );
    if (states.has(id))
      report(
        "error",
        "doc.region.portRoleOverlap",
        `input '${id}' is both an element and state port`,
        id,
        "input",
      );
    const boundary = boundaryItems(body.boundary, "inputs").find(
      (item) => item.id === id,
    );
    if (boundary?.promoted === true) {
      report(
        "error",
        "doc.region.elementPromoted",
        `element port '${id}' cannot promote a scalar widget`,
        id,
        "input",
      );
    }
    // Repeat inputs can be unplugged while editing; compilation still requires an outer input.
    if (region.kind !== "repeat" && inputIds.has(id) && !hasInput(id))
      report(
        "error",
        "doc.region.inputMissing",
        `element port '${id}' has no outer input`,
        id,
        "input",
      );
  }
  for (const id of states) {
    if (!inputIds.has(id))
      report(
        "error",
        "doc.region.statePortUndeclared",
        `state port '${id}' is not a boundary input`,
        id,
        "input",
      );
    if (inputIds.has(id) && !hasInput(id))
      report(
        "error",
        "doc.region.inputMissing",
        `state port '${id}' has no initial value`,
        id,
        "input",
      );
  }
  const stateTargets = new Map<string, string>();
  for (const [id, role] of Object.entries(outputRoles)) {
    const declaredOutput = outputIds.has(id);
    if (!declaredOutput)
      report(
        "error",
        "doc.region.outputUndeclared",
        `${role.kind} output '${id}' is not a boundary output`,
        id,
        "output",
      );
    if (id === region.continueOutput || id === region.untilOutput) {
      report(
        "error",
        "doc.region.outputContinueOverlap",
        `output '${id}' cannot have a role and be the continuation output`,
        id,
        "output",
      );
    }
    if (role.kind === "state") {
      if (!states.has(role.statePort) || !inputIds.has(role.statePort)) {
        report(
          "error",
          "doc.region.statePortMissing",
          `state output '${id}' names undeclared state input '${role.statePort}'`,
          id,
          "output",
        );
      }
      if (declaredOutput) {
        const previous = stateTargets.get(role.statePort);
        if (previous !== undefined) {
          report(
            "error",
            "doc.region.stateOutputDuplicate",
            `state outputs '${previous}' and '${id}' both target state input '${role.statePort}'`,
            id,
            "output",
          );
        } else {
          stateTargets.set(role.statePort, id);
        }
      }
    }
  }
  for (const id of states) {
    if (!stateTargets.has(id)) {
      report(
        "error",
        "doc.region.stateOutputMissing",
        `state port '${id}' requires exactly one state-role output`,
        id,
        "input",
      );
    }
  }
  if (
    region.continueOutput !== undefined &&
    !outputIds.has(region.continueOutput)
  ) {
    report(
      "error",
      "doc.region.continueUndeclared",
      `continue output '${region.continueOutput}' is not a boundary output`,
      region.continueOutput,
      "output",
    );
  }
  if (region.untilOutput !== undefined && !outputIds.has(region.untilOutput)) {
    report(
      "error",
      "doc.region.untilUndeclared",
      `until output '${region.untilOutput}' is not a boundary output`,
      region.untilOutput,
      "output",
    );
  }
  if (
    region.kind !== "repeat" &&
    ![...outputIds].some((id) => id !== region.continueOutput) &&
    Object.keys(body.nodes).length === 0
  ) {
    report(
      "error",
      "doc.region.outputRequired",
      "region requires an exported boundary output or a declared output node",
    );
  }
  if (region.maxIterations !== undefined && region.maxIterations < 1) {
    report(
      "error",
      "doc.region.maxIterations",
      "maxIterations must be at least 1",
    );
  }
  if (
    region.kind !== "repeat" &&
    (region.countPort !== undefined || region.untilOutput !== undefined)
  ) {
    report(
      "error",
      "doc.region.repeatSettings",
      "count and until are available only on repeat",
    );
  }

  if (region.kind === "repeat") {
    if (region.countPort === undefined && elements.size === 0)
      report(
        "error",
        "doc.region.roundsRequired",
        "repeat requires a count or an each-item input",
      );
    if (region.countPort !== undefined && elements.size > 0)
      report(
        "error",
        "doc.region.countElementOverlap",
        "repeat cannot combine a count and each-item inputs",
      );
    if (
      region.countPort !== undefined &&
      (inputIds.has(region.countPort) || states.has(region.countPort))
    ) {
      report(
        "error",
        "doc.region.countPortOverlap",
        "the repeat count cannot also be a body input",
        region.countPort,
        "input",
      );
    }
    if (
      region.continueOutput !== undefined ||
      region.maxIterations !== undefined
    )
      report(
        "error",
        "doc.region.repeatLegacySettings",
        "repeat uses until and its count instead of continuation and maxIterations",
      );
  } else if (region.kind === "map") {
    if (elements.size === 0)
      report(
        "error",
        "doc.region.mapElementRequired",
        "map requires at least one element port",
      );
    if (states.size > 0)
      report(
        "error",
        "doc.region.mapStateForbidden",
        "map cannot declare state ports",
      );
    if (region.continueOutput !== undefined)
      report(
        "error",
        "doc.region.continueForbidden",
        "map cannot declare continueOutput",
      );
  } else if (region.kind === "fold") {
    if (elements.size === 0)
      report(
        "error",
        "doc.region.foldElementRequired",
        "fold requires at least one element port",
      );
    if (region.continueOutput !== undefined)
      report(
        "error",
        "doc.region.continueForbidden",
        "fold cannot declare continueOutput",
      );
  } else {
    if (elements.size > 0)
      report(
        "error",
        "doc.region.whileElementForbidden",
        "while cannot declare element ports",
      );
    if (states.size === 0)
      report(
        "error",
        "doc.region.whileStateRequired",
        "while requires at least one state port",
      );
    if (region.continueOutput === undefined)
      report(
        "error",
        "doc.region.whileContinueRequired",
        "while requires continueOutput",
      );
    if (region.maxIterations === undefined)
      report(
        "error",
        "doc.region.whileMaxIterationsRequired",
        "while requires maxIterations",
      );
    if (region.binding === "cross")
      report(
        "error",
        "doc.region.whileCross",
        "while cannot use cross binding",
      );
    if (region.binding === "broadcast")
      report(
        "error",
        "doc.region.whileBroadcast",
        "while cannot use broadcast binding",
      );
  }
}

/** I2: the definition-reference graph must be acyclic. */
function checkNoRecursion(
  doc: WorkflowDocument,
  diags: Diagnostic[],
  graphEntries?: ReadonlyMap<string, CheckedGraphEntry>,
) {
  const refs = new Map<string, readonly string[]>();
  for (const [defId, def] of Object.entries(doc.graphs)) {
    const cached = graphEntries?.get(defId)?.subgraphRefs;
    if (cached !== undefined) {
      refs.set(
        defId,
        cached.filter((ref) => doc.graphs[ref] !== undefined),
      );
      continue;
    }
    const out: string[] = [];
    for (const node of Object.values(def.nodes)) {
      const ref = subgraphDefIdOf(node.type);
      if (ref !== undefined && doc.graphs[ref]) out.push(ref);
    }
    refs.set(defId, out);
  }
  const state = new Map<string, "visiting" | "done">();
  const visit = (id: string, path: readonly string[]) => {
    const s = state.get(id);
    if (s === "done") return;
    if (s === "visiting") {
      diags.push(
        diag(
          "error",
          "invariant",
          "doc.subgraph.recursive",
          `recursive subgraph definitions: ${[...path, id].join(" -> ")}`,
        ),
      );
      return;
    }
    state.set(id, "visiting");
    for (const next of refs.get(id) ?? []) visit(next, [...path, id]);
    state.set(id, "done");
  };
  for (const id of refs.keys()) visit(id, []);
}

function checkOneGraphView(
  defId: string,
  def: GraphDef,
  graphView: WorkflowDocument["view"]["graphs"][string],
  own: Diagnostic[],
): void {
  for (const nodeId of Object.keys(graphView.nodes)) {
    if (!def.nodes[nodeId]) {
      own.push(
        diag(
          "warning",
          "invariant",
          "doc.view.danglingNode",
          `[${defId}] view state for missing node '${nodeId}'`,
          { refs: [{ graphId: defId }] },
        ),
      );
    }
  }
  for (const rerouteId of Object.keys(graphView.reroutes ?? {})) {
    if (!def.reroutes[rerouteId]) {
      own.push(
        diag(
          "warning",
          "invariant",
          "doc.view.danglingReroute",
          `[${defId}] view state for missing reroute '${rerouteId}'`,
          { refs: [{ graphId: defId }] },
        ),
      );
    }
  }
  const membership = graphView.groupMembership;
  if (membership !== undefined) {
    const live = {
      nodes: def.nodes,
      reroutes: def.reroutes,
      groups: graphView.groups ?? {},
      boundary: graphView.boundary ?? {},
    };
    for (const kind of ["nodes", "reroutes", "groups", "boundary"] as const) {
      for (const [id, parent] of Object.entries(membership[kind])) {
        if (
          !Object.hasOwn(live[kind], id) ||
          !Object.hasOwn(live.groups, parent)
        )
          own.push(
            diag(
              "warning",
              "invariant",
              "doc.view.danglingGroupMember",
              `[${defId}] group membership '${kind}.${id}' references a missing item or group`,
              {
                refs: [
                  {
                    graphId: defId,
                    ...(kind === "nodes" && def.nodes[id] !== undefined
                      ? { nodeId: id }
                      : {}),
                  },
                ],
                data: { groupName: live.groups[parent]?.title },
              },
            ),
          );
      }
    }
    for (const id of Object.keys(membership.groups)) {
      const seen = new Set<string>([id]);
      let parent = membership.groups[id];
      while (parent !== undefined) {
        if (seen.has(parent)) {
          own.push(
            diag(
              "warning",
              "invariant",
              "doc.view.groupCycle",
              `[${defId}] cyclic group membership at '${id}'`,
              {
                refs: [{ graphId: defId }],
                data: { groupName: live.groups[id]?.title },
              },
            ),
          );
          break;
        }
        seen.add(parent);
        parent = membership.groups[parent];
      }
    }
  }
  for (const netId of graphView.collapsedNets ?? []) {
    if (!def.nets[netId]) {
      own.push(
        diag(
          "warning",
          "invariant",
          "doc.view.danglingNet",
          `[${defId}] collapsedNets references missing net '${netId}'`,
          { refs: [{ graphId: defId }] },
        ),
      );
    }
  }
  const collapsedSet = new Set(graphView.collapsedNets ?? []);
  for (const netId of graphView.guideNets ?? []) {
    if (!def.nets[netId]) {
      own.push(
        diag(
          "warning",
          "invariant",
          "doc.view.danglingNet",
          `[${defId}] guideNets references missing net '${netId}'`,
          { refs: [{ graphId: defId }] },
        ),
      );
    } else if (!collapsedSet.has(netId)) {
      own.push(
        diag(
          "warning",
          "invariant",
          "doc.view.guideNotCollapsed",
          `[${defId}] guideNets entry '${netId}' is not collapsed`,
          {
            refs: [{ graphId: defId }],
            data: { netName: def.nets[netId]?.name },
          },
        ),
      );
    }
  }
}

/** I8: view state must not reference unknown defs/nodes (warnings; view is non-semantic). */
function checkViewState(
  doc: WorkflowDocument,
  diags: Diagnostic[],
  graphEntries?: ReadonlyMap<string, CheckedGraphEntry>,
) {
  for (const [defId, graphView] of Object.entries(doc.view.graphs)) {
    const def = doc.graphs[defId];
    if (!def) {
      diags.push(
        diag(
          "warning",
          "invariant",
          "doc.view.danglingGraph",
          `view state for missing graph '${defId}'`,
        ),
      );
      continue;
    }
    const entry = graphEntries?.get(defId);
    const cached =
      entry === undefined ? undefined : checkedGraphViews.get(graphView);
    if (
      cached !== undefined &&
      cached.defId === defId &&
      cached.nodeKeys === entry!.nodeKeys &&
      cached.reroutes === def.reroutes &&
      cached.nets === def.nets
    ) {
      if (comparingChecks) {
        const fresh: Diagnostic[] = [];
        checkOneGraphView(defId, def, graphView, fresh);
        if (JSON.stringify(fresh) !== JSON.stringify(cached.diags)) {
          throw new Error(
            `Kept view checks of graph '${defId}' differ from fresh ones`,
          );
        }
      }
      diags.push(...cached.diags);
      continue;
    }
    const own: Diagnostic[] = [];
    checkOneGraphView(defId, def, graphView, own);
    if (entry !== undefined) {
      checkedGraphViews.set(graphView, {
        defId,
        nodeKeys: entry.nodeKeys,
        reroutes: def.reroutes,
        nets: def.nets,
        diags: own,
      });
    }
    diags.push(...own);
  }
}
