import { diag, type Diagnostic } from "../diagnostics.js";
import {
  isNodeBoundaryBinding,
  resolveDynamicAddress,
  boundaryBindingKey,
  boundaryRouteKey,
  suppressedDeliveryKey,
  type BoundaryBinding,
  type BoundaryItem,
  type BoundaryRouteLeg,
  type ExtData,
  type GraphDef,
  type LinkData,
  type NamedNetData,
  type OccurrenceLinkEndpoint,
  type ParentDeliveryIdentity,
  type WorkflowDocument,
} from "../format/document.js";
import {
  isOccurrenceAncestorOrSelf,
  isPortEndpoint,
  isRerouteRef,
  occurrenceKey,
  portAddressKey,
  portRefKey,
  samePortRef,
  asPortId,
  type GraphDefId,
  type LinkEndpoint,
  type LinkId,
  type NetId,
  type NodeId,
  type OccurrenceRef,
  type PortRef,
} from "../ids.js";
import { checkGraphTopology, subgraphDefIdOf } from "../invariants.js";
import {
  resolveBoundaryRoute,
  type SchemaResolver,
} from "../schema/derive-boundary.js";
import {
  buildGraphConnectivity,
  elaborateInterface,
  elabInputsOf,
  elabOutputsOf,
  type Connectivity,
} from "../schema/elaborate.js";
import { documentNodeResolver } from "./compile.js";
import { occurrenceDynamicView } from "./occurrence-view.js";
import {
  boundaryOutputCandidates,
  innerConstructAddress,
  matchBoundaryItem,
} from "./crossing.js";
import { boundaryItems } from "../format/document.js";
import { oncePerGraph } from "../once-per-graph.js";

/** The stop wire is owned by one use of the body, never its shared definition. */
export function regionUntilSource(
  document: WorkflowDocument,
  owner: OccurrenceRef,
): LinkEndpoint | undefined {
  const link = Object.values(
    document.occurrenceTopologies?.[occurrenceKey(owner)]?.links ?? {},
  ).find(
    (link) =>
      link.to.kind === "body" &&
      isPortEndpoint(link.to.endpoint) &&
      link.to.endpoint.node === "$region" &&
      link.to.endpoint.port === "until",
  );
  return link?.from.kind === "body" ? link.from.endpoint : undefined;
}

export type EffectiveLinkIdentity =
  | {
      readonly kind: "definition";
      readonly graphId: GraphDefId;
      readonly linkId: LinkId;
    }
  | {
      readonly kind: "parent";
      readonly graphId: GraphDefId;
      readonly linkId: LinkId;
    }
  | {
      readonly kind: "definitionNetSink";
      readonly graphId: GraphDefId;
      readonly netId: NetId;
      readonly to: PortRef;
    }
  | {
      readonly kind: "parentNetSink";
      readonly graphId: GraphDefId;
      readonly netId: NetId;
      readonly to: PortRef;
    }
  | {
      readonly kind: "parentLeg";
      readonly delivery: ParentDeliveryIdentity;
      readonly route: readonly BoundaryRouteLeg[];
    }
  | {
      readonly kind: "occurrence";
      readonly owner: OccurrenceRef;
      readonly linkId: LinkId;
    };

export interface ResolvedOccurrenceEndpoint {
  readonly graphId: GraphDefId;
  readonly instancePath: readonly NodeId[];
  readonly endpoint: LinkEndpoint;
  /** Persisted coordinate from which this derived endpoint was resolved. */
  readonly source:
    | {
        readonly kind: "definition" | "parent";
        readonly endpoint: LinkEndpoint;
      }
    | {
        readonly kind: "occurrence";
        readonly owner: OccurrenceRef;
        readonly endpoint: OccurrenceLinkEndpoint;
      };
}

export interface EffectiveLink {
  readonly identity: EffectiveLinkIdentity;
  readonly from: ResolvedOccurrenceEndpoint;
  readonly to: ResolvedOccurrenceEndpoint;
}

export interface EffectiveOccurrenceTopology {
  readonly bodyGraph: GraphDef;
  readonly links: readonly EffectiveLink[];
  readonly projectedParentLinks: readonly EffectiveLink[];
  readonly diagnostics: readonly Diagnostic[];
}

export interface FlattenOccurrenceTopologyPlan {
  readonly version: "subgraph-flatten-occurrence-plan-v1";
  readonly owner: OccurrenceRef;
  readonly links: readonly {
    readonly identity: EffectiveLinkIdentity;
    readonly from: LinkEndpoint;
    readonly to: LinkEndpoint;
    readonly ext?: ExtData;
  }[];
  readonly projectedParentLinks: readonly {
    readonly identity: EffectiveLinkIdentity;
    readonly fromGraphId: GraphDefId;
    readonly from: LinkEndpoint;
    readonly toGraphId: GraphDefId;
    readonly to: LinkEndpoint;
    readonly ext?: ExtData;
  }[];
}

export function occurrenceEndpointReferencesDefinition(
  endpoint: OccurrenceLinkEndpoint,
  graphId: string,
  nodeId: string,
): boolean {
  if (endpoint.kind === "body")
    return (
      endpoint.endpoint &&
      "node" in endpoint.endpoint &&
      endpoint.endpoint.node === nodeId
    );
  return endpoint.route.some(
    (leg) => leg.graph === graphId && leg.binding.node === nodeId,
  );
}

export function occurrenceMemberReferenced(
  document: WorkflowDocument,
  graphId: string,
  nodeId: string,
  construct: string,
  member: string,
): boolean {
  const node = document.graphs[graphId]?.nodes[nodeId];
  const referencesMember = (ref: {
    readonly node: string;
    readonly port: string;
  }): boolean => {
    if (ref.node !== nodeId) return false;
    const resolved = resolveDynamicAddress(ref, node?.dynamic);
    return (
      resolved.kind === "resolved" &&
      resolved.references.some(
        (item) => item.construct === construct && item.member === member,
      )
    );
  };
  return Object.values(document.occurrenceTopologies ?? {}).some((topology) =>
    Object.values(topology.links).some((link) =>
      [link.from, link.to].some((endpoint) => {
        if (endpoint.kind === "body") {
          const end = endpoint.endpoint;
          return (
            topology.bodyGraph === graphId &&
            "node" in end &&
            referencesMember({
              node: end.node,
              port: "tap" in end ? end.tap : end.port,
            })
          );
        }
        let parent = document.graphs[document.root];
        for (const hop of endpoint.occurrence.instancePath) {
          const instance = parent?.nodes[hop];
          const childId = instance && subgraphDefIdOf(instance.type);
          parent = childId === undefined ? undefined : document.graphs[childId];
        }
        return (
          (parent?.id === graphId &&
            referencesMember({
              node: endpoint.occurrence.node,
              port: endpoint.address.port,
            })) ||
          endpoint.route.some(
            (leg) =>
              leg.graph === graphId &&
              isNodeBoundaryBinding(leg.binding) &&
              referencesMember({
                node: leg.binding.node,
                port:
                  leg.binding.kind === "widgetTap"
                    ? leg.binding.tap
                    : leg.binding.port,
              }),
          )
        );
      }),
    ),
  );
}

const portsOverlap = (a: string, b: string): boolean =>
  a === b || b.startsWith(`${a}.`) || a.startsWith(`${b}.`);

export function occurrenceBoundaryTargets(
  document: WorkflowDocument,
  endpoint: OccurrenceLinkEndpoint,
  graphId: string,
  target: PortRef,
): boolean {
  if (endpoint.kind === "body") return false;
  let parent = document.graphs[document.root];
  for (const hop of endpoint.occurrence.instancePath) {
    const node = parent?.nodes[hop];
    const childId = node && subgraphDefIdOf(node.type);
    parent = childId === undefined ? undefined : document.graphs[childId];
  }
  if (
    parent?.id === graphId &&
    endpoint.occurrence.node === target.node &&
    portsOverlap(endpoint.address.port, target.port)
  )
    return true;
  // Each route leg addresses the inner row its binding names; the
  // occurrence address does not carry through a 'port' binding.
  for (const leg of endpoint.route) {
    if (leg.binding.kind === "widgetTap") continue;
    if (
      leg.graph === graphId &&
      leg.binding.node === target.node &&
      portsOverlap(leg.binding.port, target.port)
    )
      return true;
  }
  return false;
}

interface ProjectableLink {
  readonly link: EffectiveLink;
  readonly delivery?: ParentDeliveryIdentity;
  readonly route: readonly BoundaryRouteLeg[];
}

interface BuiltEffectiveOccurrenceTopology extends EffectiveOccurrenceTopology {
  readonly projectable: readonly ProjectableLink[];
}

interface ResolvedOwner {
  readonly parentGraph: GraphDef;
  readonly parentPath: readonly NodeId[];
  readonly node: GraphDef["nodes"][string];
  readonly bodyGraph: GraphDef;
  readonly bodyPath: readonly NodeId[];
}

export function resolveOwner(
  document: WorkflowDocument,
  owner: OccurrenceRef,
): ResolvedOwner | undefined {
  let graph = document.graphs[document.root];
  const parentPath: NodeId[] = [];
  for (const hop of owner.instancePath) {
    const node = graph?.nodes[hop];
    const childId = node && subgraphDefIdOf(node.type);
    const child = childId && document.graphs[childId];
    if (!node || !child) return undefined;
    graph = child;
    parentPath.push(hop);
  }
  const node = graph?.nodes[owner.node];
  const bodyId = node && subgraphDefIdOf(node.type);
  const bodyGraph = bodyId && document.graphs[bodyId];
  if (!graph || !node || !bodyGraph) return undefined;
  return {
    parentGraph: graph,
    parentPath,
    node,
    bodyGraph,
    bodyPath: [...parentPath, owner.node],
  };
}

const resolved = (
  graphId: GraphDefId,
  instancePath: readonly NodeId[],
  endpoint: LinkEndpoint,
  source: ResolvedOccurrenceEndpoint["source"],
): ResolvedOccurrenceEndpoint => ({ graphId, instancePath, endpoint, source });

function itemForRoute(
  graph: GraphDef,
  side: "from" | "to",
  boundaryId: string,
): BoundaryItem | undefined {
  const items =
    side === "from"
      ? boundaryOutputCandidates(graph.boundary)
      : boundaryItems(graph.boundary, "inputs");
  return items?.find((item) => item.id === boundaryId);
}

/** Resolve one persisted occurrence endpoint to the concrete body coordinate. */
function resolveOccurrenceEndpoint(
  document: WorkflowDocument,
  resolver: SchemaResolver,
  owner: OccurrenceRef,
  bodyGraph: GraphDef,
  endpoint: OccurrenceLinkEndpoint,
  side: "from" | "to",
  diagnostics: Diagnostic[],
  projected = false,
): ResolvedOccurrenceEndpoint | undefined {
  const bodyPath = [...owner.instancePath, owner.node];
  const source = { kind: "occurrence" as const, owner, endpoint };
  if (endpoint.kind === "body") {
    if (
      isPortEndpoint(endpoint.endpoint) &&
      endpoint.endpoint.node === "$region"
    ) {
      const region = resolveOwner(document, owner)?.node.region;
      const index = side === "from" && endpoint.endpoint.port === "index";
      const until =
        side === "to" &&
        endpoint.endpoint.port === "until" &&
        region?.kind === "repeat" &&
        region.untilOutput === undefined;
      if (!index && !until) {
        diagnostics.push(
          diag(
            "error",
            "compile",
            endpoint.endpoint.port === "until"
              ? "occurrence.topology.regionUntil"
              : "occurrence.topology.regionIndex",
            "Region controls require their immediate region and declared direction",
          ),
        );
        return undefined;
      }
    }
    return resolved(bodyGraph.id, bodyPath, endpoint.endpoint, source);
  }
  if (!isOccurrenceAncestorOrSelf(endpoint.occurrence, owner)) {
    diagnostics.push(
      diag(
        "error",
        "compile",
        "occurrence.topology.routeOwner",
        `occurrence endpoint '${occurrenceKey(endpoint.occurrence)}' is not an ancestor of '${occurrenceKey(owner)}'`,
      ),
    );
    return undefined;
  }

  const resolveNode = documentNodeResolver(document, resolver);
  let occurrence = endpoint.occurrence;
  let address = endpoint.address.port;
  let finalGraph: GraphDef | undefined;
  let finalPath: readonly NodeId[] = [];
  let finalEndpoint: LinkEndpoint | undefined;
  for (const [legIndex, leg] of endpoint.route.entries()) {
    const at = resolveOwner(document, occurrence);
    if (!at || at.bodyGraph.id !== leg.graph) {
      diagnostics.push(
        diag(
          "error",
          "compile",
          "occurrence.topology.routeMissing",
          `route leg '${leg.boundaryId}' does not resolve graph '${leg.graph}' from occurrence '${occurrenceKey(occurrence)}'`,
        ),
      );
      return undefined;
    }
    const item = itemForRoute(at.bodyGraph, side, leg.boundaryId);
    if (!item) {
      diagnostics.push(
        diag(
          "error",
          "compile",
          "occurrence.topology.routeMissing",
          `route leg '${leg.boundaryId}' is missing from graph '${leg.graph}'`,
        ),
      );
      return undefined;
    }
    const bindings =
      side === "from" ? [item.binds] : [item.binds, ...(item.alsoBinds ?? [])];
    const wanted = boundaryBindingKey(leg.binding);
    const matches = bindings
      .map((binding, index) => ({ binding, index }))
      .filter(({ binding }) => boundaryBindingKey(binding) === wanted);
    if (matches.length !== 1) {
      diagnostics.push(
        diag(
          "error",
          "compile",
          matches.length === 0
            ? "occurrence.topology.routeMissing"
            : "occurrence.topology.routeAmbiguous",
          `route leg '${leg.boundaryId}' in graph '${leg.graph}' matches ${matches.length} current bindings`,
        ),
      );
      return undefined;
    }
    const match = matches[0]!;
    if (match.binding.viaReroute !== undefined) {
      if (
        legIndex !== endpoint.route.length - 1 ||
        !at.bodyGraph.reroutes[match.binding.viaReroute]
      ) {
        diagnostics.push(
          diag(
            "error",
            "compile",
            "occurrence.topology.routeMissing",
            `junction route leg '${leg.boundaryId}' must terminate a boundary route`,
          ),
        );
        return undefined;
      }
      finalGraph = at.bodyGraph;
      finalPath = at.bodyPath;
      finalEndpoint = { reroute: match.binding.viaReroute };
      continue;
    }
    if (match.binding.kind === "widgetTap") {
      if (side !== "from" || legIndex !== endpoint.route.length - 1) {
        diagnostics.push(
          diag(
            "error",
            "compile",
            "occurrence.topology.routeMissing",
            `widget tap route leg '${leg.boundaryId}' must terminate an output route`,
          ),
        );
        return undefined;
      }
      finalGraph = at.bodyGraph;
      finalPath = at.bodyPath;
      finalEndpoint = { node: match.binding.node, tap: match.binding.tap };
      continue;
    }
    if (!isNodeBoundaryBinding(match.binding)) return undefined;
    // A retained row names the missing node; its old delivery is no longer live.
    if (projected && at.bodyGraph.nodes[match.binding.node] === undefined)
      return undefined;
    let ref: PortRef = match.binding;
    if (match.binding.kind === "construct") {
      const port = innerConstructAddress(
        at.bodyGraph,
        match.binding,
        item.id,
        address,
        (node) => resolveNode(at.bodyGraph.id, node, at.bodyPath),
      );
      if (port === undefined) {
        const targetNode = at.bodyGraph.nodes[match.binding.node];
        const danglingConstruct =
          projected &&
          (targetNode === undefined ||
            (() => {
              const schema = resolveNode(
                at.bodyGraph.id,
                targetNode,
                at.bodyPath,
              );
              if (schema === undefined) return false;
              const route = resolveBoundaryRoute(
                schema,
                match.binding,
                side === "from" ? "output" : "input",
                targetNode.values,
                targetNode.dynamic,
              );
              return (
                route.ok &&
                route.route.terminal.kind === "port" &&
                route.route.terminal.slot.unavailable?.code ===
                  "boundary.danglingNode"
              );
            })());
        if (!danglingConstruct) {
          diagnostics.push(
            diag(
              "error",
              "compile",
              "occurrence.topology.routeMissing",
              `route leg '${leg.boundaryId}' does not resolve address '${address}'`,
            ),
          );
        }
        return undefined;
      }
      ref = { node: match.binding.node, port: asPortId(port) };
    }
    address = ref.port;
    finalGraph = at.bodyGraph;
    finalPath = at.bodyPath;
    finalEndpoint = ref;
    occurrence = { instancePath: at.bodyPath, node: ref.node };
  }
  if (!finalGraph || finalGraph.id !== bodyGraph.id || !finalEndpoint) {
    diagnostics.push(
      diag(
        "error",
        "compile",
        "occurrence.topology.routeMissing",
        `route for occurrence '${occurrenceKey(owner)}' does not terminate in body graph '${bodyGraph.id}'`,
      ),
    );
    return undefined;
  }
  return resolved(finalGraph.id, finalPath, finalEndpoint, source);
}

/** Resolve an authored local-link endpoint through the same boundary routes as compile. */
export function resolveOccurrenceLinkEndpoint(
  document: WorkflowDocument,
  resolver: SchemaResolver,
  owner: OccurrenceRef,
  endpoint: OccurrenceLinkEndpoint,
  side: "from" | "to",
): {
  readonly endpoint?: ResolvedOccurrenceEndpoint;
  readonly diagnostics: readonly Diagnostic[];
} {
  const diagnostics: Diagnostic[] = [];
  const at = resolveOwner(document, owner);
  if (!at) {
    diagnostics.push(
      diag(
        "error",
        "compile",
        "occurrence.topology.ownerMissing",
        `occurrence '${occurrenceKey(owner)}' does not resolve to a subgraph instance`,
      ),
    );
    return { diagnostics };
  }
  const resolvedEndpoint = resolveOccurrenceEndpoint(
    document,
    resolver,
    owner,
    at.bodyGraph,
    endpoint,
    side,
    diagnostics,
  );
  return {
    ...(resolvedEndpoint ? { endpoint: resolvedEndpoint } : {}),
    diagnostics,
  };
}

function projectedEndpoints(
  document: WorkflowDocument,
  resolver: SchemaResolver,
  owner: OccurrenceRef,
  at: ResolvedOwner,
  endpoint: PortRef,
  side: "from" | "to",
  diagnostics: Diagnostic[],
): {
  readonly endpoint: ResolvedOccurrenceEndpoint;
  readonly route: readonly BoundaryRouteLeg[];
}[] {
  const items =
    side === "from"
      ? boundaryOutputCandidates(at.bodyGraph.boundary)
      : boundaryItems(at.bodyGraph.boundary, "inputs");
  const match = matchBoundaryItem(items, endpoint);
  if (!match.ok) return [];
  const item = match.item;
  const bindings =
    side === "from" ? [item.binds] : [item.binds, ...(item.alsoBinds ?? [])];
  const out: {
    endpoint: ResolvedOccurrenceEndpoint;
    route: readonly BoundaryRouteLeg[];
  }[] = [];
  for (const binding of bindings) {
    const route = [{ graph: at.bodyGraph.id, boundaryId: item.id, binding }];
    const occurrenceEndpoint: OccurrenceLinkEndpoint = {
      kind: "boundary",
      occurrence: owner,
      address: { port: endpoint.port },
      route,
    };
    const target = resolveOccurrenceEndpoint(
      document,
      resolver,
      owner,
      at.bodyGraph,
      occurrenceEndpoint,
      side,
      diagnostics,
      true,
    );
    if (target) out.push({ endpoint: target, route });
  }
  return out;
}

interface NodeDeliveries {
  readonly links: LinkData[];
  readonly sinks: (readonly [NamedNetData, PortRef])[];
}

/** The links and net sinks that start or end at each node's ports, in graph order. */
const deliveriesByNode = oncePerGraph(
  (graph: GraphDef) => {
    const byNode = new Map<string, NodeDeliveries>();
    const of = (node: string): NodeDeliveries => {
      let entry = byNode.get(node);
      if (entry === undefined)
        byNode.set(node, (entry = { links: [], sinks: [] }));
      return entry;
    };
    for (const link of Object.values(graph.links)) {
      const nodes = new Set(
        [link.from, link.to].flatMap((end) =>
          isPortEndpoint(end) ? [end.node] : [],
        ),
      );
      for (const node of nodes) of(node).links.push(link);
    }
    for (const net of Object.values(graph.nets))
      for (const sink of net.sinks) {
        for (const node of new Set([net.source.node, sink.node]))
          of(node).sinks.push([net, sink]);
      }
    return byNode;
  },
  (byNode) =>
    (node: string): NodeDeliveries | undefined =>
      byNode.get(node),
);

function buildEffectiveOccurrenceTopology(
  document: WorkflowDocument,
  resolver: SchemaResolver,
  owner: OccurrenceRef,
): BuiltEffectiveOccurrenceTopology {
  const diagnostics: Diagnostic[] = [];
  const at = resolveOwner(document, owner);
  const fallback = document.graphs[document.root]!;
  if (!at) {
    diagnostics.push(
      diag(
        "error",
        "compile",
        "occurrence.topology.ownerMissing",
        `occurrence '${occurrenceKey(owner)}' does not resolve to a subgraph instance`,
      ),
    );
    return {
      bodyGraph: fallback,
      links: [],
      projectedParentLinks: [],
      diagnostics,
      projectable: [],
    };
  }
  const topology = document.occurrenceTopologies?.[occurrenceKey(owner)];
  if (topology && topology.bodyGraph !== at.bodyGraph.id) {
    diagnostics.push(
      diag(
        "error",
        "compile",
        "occurrence.topology.bodyMismatch",
        `occurrence '${occurrenceKey(owner)}' records body '${topology.bodyGraph}', but resolves to '${at.bodyGraph.id}'`,
      ),
    );
    return {
      bodyGraph: at.bodyGraph,
      links: [],
      projectedParentLinks: [],
      diagnostics,
      projectable: [],
    };
  }

  const suppressions = new Set(
    (topology?.suppressedDeliveries ?? []).map(suppressedDeliveryKey),
  );
  const links: EffectiveLink[] = [];
  for (const link of Object.values(at.bodyGraph.links)) {
    if (
      suppressions.has(suppressedDeliveryKey({ kind: "link", linkId: link.id }))
    )
      continue;
    links.push({
      identity: {
        kind: "definition",
        graphId: at.bodyGraph.id,
        linkId: link.id,
      },
      from: resolved(at.bodyGraph.id, at.bodyPath, link.from, {
        kind: "definition",
        endpoint: link.from,
      }),
      to: resolved(at.bodyGraph.id, at.bodyPath, link.to, {
        kind: "definition",
        endpoint: link.to,
      }),
    });
  }
  for (const net of Object.values(at.bodyGraph.nets)) {
    for (const to of net.sinks) {
      if (
        suppressions.has(
          suppressedDeliveryKey({ kind: "netSink", netId: net.id, to }),
        )
      )
        continue;
      links.push({
        identity: {
          kind: "definitionNetSink",
          graphId: at.bodyGraph.id,
          netId: net.id,
          to,
        },
        from: resolved(at.bodyGraph.id, at.bodyPath, net.source, {
          kind: "definition",
          endpoint: net.source,
        }),
        to: resolved(at.bodyGraph.id, at.bodyPath, to, {
          kind: "definition",
          endpoint: to,
        }),
      });
    }
  }
  for (const link of Object.values(topology?.links ?? {})) {
    if (
      link.to.kind === "body" &&
      isPortEndpoint(link.to.endpoint) &&
      link.to.endpoint.node === "$region" &&
      link.to.endpoint.port === "until" &&
      link.from.kind !== "body"
    ) {
      diagnostics.push(
        diag(
          "error",
          "compile",
          "occurrence.topology.regionUntil",
          "Until accepts only a source inside its own body",
        ),
      );
      continue;
    }
    const from = resolveOccurrenceEndpoint(
      document,
      resolver,
      owner,
      at.bodyGraph,
      link.from,
      "from",
      diagnostics,
    );
    const to = resolveOccurrenceEndpoint(
      document,
      resolver,
      owner,
      at.bodyGraph,
      link.to,
      "to",
      diagnostics,
    );
    if (!from || !to) continue;
    links.push({
      identity: { kind: "occurrence", owner, linkId: link.id },
      from,
      to,
    });
  }

  const projectedParentLinks: EffectiveLink[] = [];
  const projectedProjectable: ProjectableLink[] = [];
  const project = (
    identity: EffectiveLinkIdentity,
    delivery: ParentDeliveryIdentity | undefined,
    from: ResolvedOccurrenceEndpoint,
    to: ResolvedOccurrenceEndpoint,
    inheritedRoute: readonly BoundaryRouteLeg[],
  ): void => {
    if (isPortEndpoint(from.endpoint) && from.endpoint.node === owner.node) {
      const targets = projectedEndpoints(
        document,
        resolver,
        owner,
        at,
        from.endpoint,
        "from",
        diagnostics,
      );
      for (const target of targets) {
        const route = [...inheritedRoute, ...target.route];
        if (
          delivery &&
          suppressions.has(
            suppressedDeliveryKey({ kind: "projectedLeg", delivery, route }),
          )
        )
          continue;
        const link = {
          identity: delivery
            ? { kind: "parentLeg" as const, delivery, route }
            : identity,
          from: target.endpoint,
          to,
        };
        projectedParentLinks.push(link);
        projectedProjectable.push({
          link,
          ...(delivery ? { delivery } : {}),
          route,
        });
      }
    }
    if (isPortEndpoint(to.endpoint) && to.endpoint.node === owner.node) {
      const targets = projectedEndpoints(
        document,
        resolver,
        owner,
        at,
        to.endpoint,
        "to",
        diagnostics,
      );
      for (const target of targets) {
        const route = [...inheritedRoute, ...target.route];
        if (
          delivery &&
          suppressions.has(
            suppressedDeliveryKey({ kind: "projectedLeg", delivery, route }),
          )
        )
          continue;
        const link = {
          identity: delivery
            ? { kind: "parentLeg" as const, delivery, route }
            : identity,
          from,
          to: target.endpoint,
        };
        projectedParentLinks.push(link);
        projectedProjectable.push({
          link,
          ...(delivery ? { delivery } : {}),
          route,
        });
      }
    }
  };
  if (at.parentPath.length === 0) {
    // Only a wire at the subgraph node's own ports projects into its body.
    const own = deliveriesByNode(at.parentGraph)(owner.node);
    for (const link of own?.links ?? []) {
      const from = resolved(at.parentGraph.id, at.parentPath, link.from, {
        kind: "parent",
        endpoint: link.from,
      });
      const to = resolved(at.parentGraph.id, at.parentPath, link.to, {
        kind: "parent",
        endpoint: link.to,
      });
      project(
        { kind: "parent", graphId: at.parentGraph.id, linkId: link.id },
        { kind: "link", graph: at.parentGraph.id, linkId: link.id },
        from,
        to,
        [],
      );
    }
    for (const [net, sink] of own?.sinks ?? []) {
      const from = resolved(at.parentGraph.id, at.parentPath, net.source, {
        kind: "parent",
        endpoint: net.source,
      });
      const to = resolved(at.parentGraph.id, at.parentPath, sink, {
        kind: "parent",
        endpoint: sink,
      });
      project(
        {
          kind: "parentNetSink",
          graphId: at.parentGraph.id,
          netId: net.id,
          to: sink,
        },
        { kind: "netSink", graph: at.parentGraph.id, netId: net.id, to: sink },
        from,
        to,
        [],
      );
    }
  } else {
    const parentOwner: OccurrenceRef = {
      instancePath: at.parentPath.slice(0, -1),
      node: at.parentPath[at.parentPath.length - 1]!,
    };
    const parent = buildEffectiveOccurrenceTopology(
      document,
      resolver,
      parentOwner,
    );
    diagnostics.push(...parent.diagnostics);
    for (const projected of parent.projectable) {
      const link = projected.link;
      const identity: EffectiveLinkIdentity =
        link.identity.kind === "definition"
          ? {
              kind: "parent",
              graphId: link.identity.graphId,
              linkId: link.identity.linkId,
            }
          : link.identity.kind === "definitionNetSink"
            ? {
                kind: "parentNetSink",
                graphId: link.identity.graphId,
                netId: link.identity.netId,
                to: link.identity.to,
              }
            : link.identity;
      project(
        identity,
        projected.delivery,
        link.from,
        link.to,
        projected.route,
      );
    }
  }

  const drivers = new Map<string, EffectiveLink>();
  const drivenLinks =
    document.occurrenceTopologies === undefined
      ? links
      : [
          ...links,
          ...projectedParentLinks.filter(
            (link) => link.to.graphId === at.bodyGraph.id,
          ),
        ];
  for (const link of drivenLinks) {
    const key = isPortEndpoint(link.to.endpoint)
      ? portRefKey(link.to.endpoint)
      : JSON.stringify(link.to.endpoint);
    if (drivers.has(key))
      diagnostics.push(
        diag(
          "error",
          "compile",
          "occurrence.topology.multipleDrivers",
          `effective endpoint ${JSON.stringify(link.to.endpoint)} has multiple drivers`,
          isPortEndpoint(link.to.endpoint)
            ? {
                anchor: {
                  occurrence: {
                    instancePath: link.to.instancePath,
                    node: link.to.endpoint.node,
                  },
                  port: link.to.endpoint,
                },
                refs: [
                  {
                    graphId: link.to.graphId,
                    nodeId: link.to.endpoint.node,
                    portId: link.to.endpoint.port,
                    direction: "input",
                  },
                ],
              }
            : { anchor: { occurrence: owner } },
        ),
      );
    else drivers.set(key, link);
  }
  for (const link of links) {
    if (
      !isPortEndpoint(link.to.endpoint) ||
      link.to.endpoint.node !== "$region" ||
      link.to.endpoint.port !== "until"
    )
      continue;
    let source = link.from;
    const seen = new Set<string>();
    while (
      isRerouteRef(source.endpoint) &&
      !seen.has(source.endpoint.reroute)
    ) {
      seen.add(source.endpoint.reroute);
      const driver = drivers.get(JSON.stringify(source.endpoint));
      if (driver === undefined) break;
      source = driver.from;
    }
    if (
      source.graphId !== at.bodyGraph.id ||
      source.instancePath.length !== at.bodyPath.length ||
      source.instancePath.some((node, index) => node !== at.bodyPath[index]) ||
      (source.source.kind === "occurrence" &&
        source.source.endpoint.kind === "boundary")
    )
      diagnostics.push(
        diag(
          "error",
          "compile",
          "occurrence.topology.regionUntil",
          "Until accepts only a source inside its own body",
        ),
      );
  }
  if (topology) {
    // Local endpoint validation needs the same state as the drilled view.
    const dynamicView = occurrenceDynamicView(document, resolver, at.bodyPath);
    const occupied = new Set([
      ...Object.keys(at.bodyGraph.nodes),
      ...Object.keys(at.bodyGraph.reroutes),
    ]);
    const validationLinks = Object.fromEntries(
      links
        .filter(
          (link) =>
            !(
              isPortEndpoint(link.from.endpoint) &&
              link.from.endpoint.node === "$region" &&
              link.from.endpoint.port === "index"
            ) &&
            !(
              isPortEndpoint(link.to.endpoint) &&
              link.to.endpoint.node === "$region" &&
              link.to.endpoint.port === "until"
            ),
        )
        .map((link, index) => {
          let id = `__effective_validation_${index}`;
          while (occupied.has(id)) id += "_";
          occupied.add(id);
          return [
            id,
            {
              id: id as LinkId,
              from: link.from.endpoint,
              to: link.to.endpoint,
            },
          ];
        }),
    ) as GraphDef["links"];
    const validationGraph: GraphDef = {
      ...at.bodyGraph,
      reroutes: { ...at.bodyGraph.reroutes, ...topology.reroutes },
      links: validationLinks,
      nets: {},
    };
    const effectiveValidationCodes = new Set([
      "doc.link.dangling",
      "doc.link.tapTarget",
      "doc.reroute.cycle",
      "doc.tap.cycle",
    ]);
    diagnostics.push(
      ...checkGraphTopology(document, validationGraph).filter((diagnostic) =>
        effectiveValidationCodes.has(diagnostic.code),
      ),
    );

    const baseConnectivity = buildGraphConnectivity(validationGraph);
    const projectedInputs = new Map<NodeId, Set<string>>();
    const projectedInputPorts = new Map<NodeId, Set<string>>();
    const projectedOutputs = new Map<NodeId, Set<string>>();
    const projectedOutputPorts = new Map<NodeId, Set<string>>();
    const recordProjected = (
      map: Map<NodeId, Set<string>>,
      ref: PortRef,
    ): void => {
      let addresses = map.get(ref.node);
      if (!addresses) map.set(ref.node, (addresses = new Set()));
      addresses.add(portAddressKey(ref.port));
    };
    for (const link of projectedParentLinks) {
      if (
        link.from.graphId === at.bodyGraph.id &&
        isPortEndpoint(link.from.endpoint)
      ) {
        recordProjected(projectedOutputs, link.from.endpoint);
        let ports = projectedOutputPorts.get(link.from.endpoint.node);
        if (!ports)
          projectedOutputPorts.set(
            link.from.endpoint.node,
            (ports = new Set()),
          );
        ports.add(link.from.endpoint.port);
      }
      if (
        link.to.graphId === at.bodyGraph.id &&
        isPortEndpoint(link.to.endpoint)
      ) {
        recordProjected(projectedInputs, link.to.endpoint);
        let ports = projectedInputPorts.get(link.to.endpoint.node);
        if (!ports)
          projectedInputPorts.set(link.to.endpoint.node, (ports = new Set()));
        ports.add(link.to.endpoint.port);
      }
    }
    const connectivity = (nodeId: NodeId): Connectivity => {
      const base = baseConnectivity(nodeId);
      const inputs = projectedInputs.get(nodeId);
      const outputs = projectedOutputs.get(nodeId);
      if (!inputs && !outputs) return base;
      return {
        isWidgetTapConnected: (port) =>
          base.isWidgetTapConnected?.(port) ?? false,
        isInputConnected: (port) =>
          inputs?.has(portAddressKey(port)) || base.isInputConnected(port),
        isOutputConnected: (port, kind) =>
          (kind !== "tap" && outputs?.has(portAddressKey(port))) ||
          base.isOutputConnected(port, kind),
        inputPorts: () => [
          ...new Set([
            ...(base.inputPorts?.() ?? []),
            ...(projectedInputPorts.get(nodeId) ?? []),
          ]),
        ],
        outputPorts: () => [
          ...new Set([
            ...(base.outputPorts?.() ?? []),
            ...(projectedOutputPorts.get(nodeId) ?? []),
          ]),
        ],
      };
    };
    const resolveNode = documentNodeResolver(document, resolver);
    const ports = new Map<
      NodeId,
      {
        readonly inputs: ReadonlySet<string>;
        readonly outputs: ReadonlySet<string>;
      }
    >();
    const portsFor = (nodeId: NodeId) => {
      const cached = ports.get(nodeId);
      if (cached) return cached;
      const node = at.bodyGraph.nodes[nodeId];
      const schema = node && resolveNode(at.bodyGraph.id, node);
      const dynamic = node && (dynamicView.dynamic.get(nodeId) ?? node.dynamic);
      const values = node && (dynamicView.values.get(nodeId) ?? node.values);
      const state = node &&
        values && {
          values,
          ...(dynamic ? { dynamic } : {}),
          ...(node.additionalInputs !== undefined
            ? { additionalInputs: node.additionalInputs }
            : {}),
        };
      const elaborated =
        schema &&
        state &&
        elaborateInterface(schema, state, connectivity(nodeId), {
          promoteGhosts: false,
          nodeId,
        });
      const result = {
        inputs: new Set(
          elaborated
            ? elabInputsOf(elaborated)
                .filter((input) => input.spec.socketless !== true)
                .map((input) => portAddressKey(input.address.port))
            : [],
        ),
        outputs: new Set(
          elaborated
            ? elabOutputsOf(elaborated).map((output) =>
                portAddressKey(output.address.port),
              )
            : [],
        ),
      };
      ports.set(nodeId, result);
      return result;
    };
    const validatePort = (
      endpoint: ResolvedOccurrenceEndpoint,
      side: "source" | "target",
    ): void => {
      if (
        !isPortEndpoint(endpoint.endpoint) ||
        endpoint.graphId !== at.bodyGraph.id
      )
        return;
      if (
        side === "source" &&
        endpoint.endpoint.node === "$region" &&
        endpoint.endpoint.port === "index"
      )
        return;
      if (
        side === "target" &&
        endpoint.endpoint.node === "$region" &&
        endpoint.endpoint.port === "until"
      )
        return;
      const key = portAddressKey(endpoint.endpoint.port);
      const available = portsFor(endpoint.endpoint.node);
      const expected = side === "source" ? available.outputs : available.inputs;
      const opposite = side === "source" ? available.inputs : available.outputs;
      if (expected.has(key)) return;
      diagnostics.push(
        diag(
          "error",
          "compile",
          opposite.has(key)
            ? "occurrence.topology.endpointDirection"
            : "occurrence.topology.endpointMissing",
          `${endpoint.endpoint.node}.${endpoint.endpoint.port}: ${side} port is unavailable`,
        ),
      );
    };
    for (const link of [...links, ...projectedParentLinks]) {
      validatePort(link.from, "source");
      validatePort(link.to, "target");
    }
  }
  const localProjectable: ProjectableLink[] = links.map((link) => {
    const delivery: ParentDeliveryIdentity | undefined =
      link.identity.kind === "definition"
        ? {
            kind: "link",
            graph: link.identity.graphId,
            linkId: link.identity.linkId,
          }
        : link.identity.kind === "definitionNetSink"
          ? {
              kind: "netSink",
              graph: link.identity.graphId,
              netId: link.identity.netId,
              to: link.identity.to,
            }
          : undefined;
    return { link, ...(delivery ? { delivery } : {}), route: [] };
  });
  return {
    bodyGraph:
      topology?.reroutes === undefined
        ? at.bodyGraph
        : {
            ...at.bodyGraph,
            reroutes: { ...at.bodyGraph.reroutes, ...topology.reroutes },
          },
    links,
    projectedParentLinks,
    diagnostics,
    projectable: [...localProjectable, ...projectedProjectable],
  };
}

export function effectiveOccurrenceTopology(
  document: WorkflowDocument,
  resolver: SchemaResolver,
  owner: OccurrenceRef,
): EffectiveOccurrenceTopology {
  const { projectable: _projectable, ...effective } =
    buildEffectiveOccurrenceTopology(document, resolver, owner);
  return effective;
}

/** Whether the resolved occurrence topology drives one exact input coordinate. */
export function effectiveTopologyDrivesPort(
  topology: EffectiveOccurrenceTopology,
  graphId: GraphDefId,
  instancePath: readonly NodeId[],
  target: PortRef,
): boolean {
  return [...topology.links, ...topology.projectedParentLinks].some(
    (link) =>
      link.to.graphId === graphId &&
      link.to.instancePath.length === instancePath.length &&
      link.to.instancePath.every(
        (nodeId, index) => nodeId === instancePath[index],
      ) &&
      isPortEndpoint(link.to.endpoint) &&
      samePortRef(link.to.endpoint, target),
  );
}

export function planFlattenOccurrenceTopology(
  document: WorkflowDocument,
  resolver: SchemaResolver,
  owner: OccurrenceRef,
): {
  readonly plan?: FlattenOccurrenceTopologyPlan;
  readonly diagnostics: readonly Diagnostic[];
} {
  if (document.occurrenceTopologies?.[occurrenceKey(owner)] === undefined)
    return { diagnostics: [] };
  const effective = effectiveOccurrenceTopology(document, resolver, owner);
  if (
    effective.diagnostics.some((diagnostic) => diagnostic.severity === "error")
  ) {
    return { diagnostics: effective.diagnostics };
  }
  const extension = (identity: EffectiveLinkIdentity): ExtData | undefined => {
    if (identity.kind === "definition" || identity.kind === "parent") {
      return document.graphs[identity.graphId]?.links[identity.linkId]?.ext;
    }
    if (identity.kind === "occurrence") {
      return document.occurrenceTopologies?.[occurrenceKey(identity.owner)]
        ?.links[identity.linkId]?.ext;
    }
    if (identity.kind === "parentLeg" && identity.delivery.kind === "link") {
      return document.graphs[identity.delivery.graph]?.links[
        identity.delivery.linkId
      ]?.ext;
    }
    return undefined;
  };
  const project = (link: EffectiveLink) => {
    const ext = extension(link.identity);
    return {
      identity: link.identity,
      from: link.from.endpoint,
      to: link.to.endpoint,
      ...(ext !== undefined ? { ext } : {}),
    };
  };
  return {
    plan: {
      version: "subgraph-flatten-occurrence-plan-v1",
      owner,
      links: effective.links.map(project),
      projectedParentLinks: effective.projectedParentLinks.map((link) => {
        const ext = extension(link.identity);
        return {
          identity: link.identity,
          fromGraphId: link.from.graphId,
          from: link.from.endpoint,
          toGraphId: link.to.graphId,
          to: link.to.endpoint,
          ...(ext !== undefined ? { ext } : {}),
        };
      }),
    },
    diagnostics: effective.diagnostics,
  };
}

/** Exact route identity used by compile's projected-leg filter. */
export const effectiveRouteKey = (route: readonly BoundaryRouteLeg[]): string =>
  boundaryRouteKey(route);
