import {
  boundaryItems,
  type GraphDef,
  type WorkflowDocument,
} from "../format/document.js";
import {
  asNodeId,
  asPortId,
  isPortEndpoint,
  isWidgetTapRef,
  occurrenceKey,
  type LinkEndpoint,
  type LinkId,
  type NodeId,
  type OccurrenceRef,
  type PortRef,
} from "../ids.js";
import { subgraphDefIdOf } from "../invariants.js";
import {
  buildRerouteIndex,
  traceEndpointAll,
  type RerouteTrace,
} from "../reroute.js";
import type { SchemaResolver } from "../schema/derive-boundary.js";
import { buildGraphConnectivity } from "../schema/elaborate.js";
import {
  cardinalityOf,
  inputsOf,
  type OuterSource,
  type TypeExpr,
} from "../schema/model.js";
import { effectiveWidgetDefault } from "../schema/widget-defaults.js";
import {
  combineListCountFacts,
  graphWiresOf,
  solveGraphTypes,
  wireTouchedNodes,
  type GraphWires,
  type ListCountFact,
  type SolveKeep,
  type SolveOptions,
  type SolveResult,
} from "../schema/solve.js";
import { documentNodeResolver } from "./compile.js";
import { outerConstructAddress } from "./crossing.js";
import {
  effectiveOccurrenceTopology,
  resolveOccurrenceLinkEndpoint,
  resolveOwner,
  type EffectiveLink,
  type EffectiveLinkIdentity,
  type EffectiveOccurrenceTopology,
} from "./effective-topology.js";
import { occurrenceDynamicView } from "./occurrence-view.js";

type ProjectedTypeConstraint = NonNullable<
  SolveOptions["projectedInputs"]
>[number] & {
  readonly variableSource: symbol;
  readonly identity: EffectiveLinkIdentity;
};

/** Held metadata is owned by a concrete producer, not its shared definition. */
export type OccurrenceListCountEstimate = (
  instancePath: readonly NodeId[],
  node: NodeId,
  port: string,
) => Extract<ListCountFact, { kind: "estimate" }> | undefined;

export interface OccurrenceSolveOptions
  extends Pick<SolveOptions, "fileFacts"> {
  readonly estimateOf?: OccurrenceListCountEstimate;
  /** Bound last-run decisions used only when no current count fact is available. */
  readonly fallbackCounts?: ListCountChoices;
  /** Where the solve of a graph as its own definition finds what its last solve kept, and puts what it keeps. */
  readonly kept?: {
    readonly prior: (graphId: string) => OccurrenceSolveKeep | undefined;
    readonly out: (graphId: string, keep: OccurrenceSolveKeep) => void;
  };
}

/** The port tables one solve of a graph kept, with the graph they were read from. */
export interface OccurrenceSolveKeep {
  readonly wires: GraphWires;
  readonly solve: SolveKeep;
}

function projectTypeThroughRegionInputs(
  document: WorkflowDocument,
  resolve: SchemaResolver,
  link: EffectiveLink,
  type: TypeExpr,
): TypeExpr {
  if (link.identity.kind !== "parentLeg") return type;
  const addresses = new Map<
    NonNullable<typeof link.identity.route>[number],
    string
  >();
  let address = isPortEndpoint(link.to.endpoint)
    ? (link.to.endpoint.port as string)
    : undefined;
  const resolveNode = documentNodeResolver(document, resolve);
  for (const leg of [...link.identity.route].reverse()) {
    if (address === undefined) break;
    const body = document.graphs[leg.graph];
    address =
      leg.binding.kind === "construct" && body !== undefined
        ? outerConstructAddress(
            body,
            leg.binding,
            leg.boundaryId,
            address,
            (node) => resolveNode(body.id, node),
          )
        : leg.boundaryId;
    if (address !== undefined) addresses.set(leg, address);
  }
  let graph = document.graphs[document.root];
  let routeIndex = 0;
  let projected = type;
  for (const nodeId of link.to.instancePath) {
    const node = graph?.nodes[nodeId];
    const bodyId = subgraphDefIdOf(node?.type ?? "");
    if (node === undefined || bodyId === undefined) break;
    const index = link.identity.route.findIndex(
      (leg, candidate) => candidate >= routeIndex && leg.graph === bodyId,
    );
    if (index >= 0) {
      const leg = link.identity.route[index]!;
      if (
        node.region?.elementPorts?.includes(
          addresses.get(leg) ?? leg.boundaryId,
        ) &&
        projected.kind === "list"
      )
        projected = projected.element;
      routeIndex = index + 1;
    }
    graph = document.graphs[bodyId];
  }
  return projected;
}

export function occurrenceTypeSolver(
  document: WorkflowDocument,
  resolve: SchemaResolver,
  options: OccurrenceSolveOptions = {},
) {
  const resolveDocumentNode = documentNodeResolver(document, resolve);
  const types = new Map<EffectiveLinkIdentity, TypeExpr>();
  type ProjectionSolve = {
    readonly graph: GraphDef;
    readonly result: SolveResult;
    readonly projectedInputs: readonly ProjectedTypeConstraint[];
    readonly variableSources: ReadonlyMap<NodeId, symbol>;
  };
  const cache = new Map<string, ProjectionSolve>();
  const constraintsOf = (
    effective: EffectiveOccurrenceTopology | undefined,
    targetGraphId: string,
  ): readonly ProjectedTypeConstraint[] => {
    const successors = new Map<string, LinkEndpoint[]>();
    for (const wire of effective?.links ?? []) {
      if (!("reroute" in wire.from.endpoint)) continue;
      const ends = successors.get(wire.from.endpoint.reroute) ?? [];
      ends.push(wire.to.endpoint);
      successors.set(wire.from.endpoint.reroute, ends);
    }
    return (effective?.projectedParentLinks ?? []).flatMap((link) => {
      if (link.to.graphId !== targetGraphId) return [];
      const solved = solveProjectionGraph(
        link.from.graphId,
        link.from.instancePath,
      );
      if (solved === undefined) return [];
      const targets: PortRef[] = [];
      const pending = [link.to.endpoint];
      const visited = new Set<string>();
      for (let index = 0; index < pending.length; index++) {
        const end = pending[index]!;
        if (isPortEndpoint(end)) targets.push(end);
        else if ("reroute" in end && !visited.has(end.reroute)) {
          visited.add(end.reroute);
          pending.push(...(successors.get(end.reroute) ?? []));
        }
      }
      const upstream = traceEndpointAll(
        solved.graph,
        link.from.endpoint,
        buildRerouteIndex(solved.graph),
      );
      const traces: readonly RerouteTrace[] =
        isWidgetTapRef(link.from.endpoint) &&
        upstream.some((trace) => trace.kind === "undriven")
          ? [
              {
                kind: "tapValue",
                node: link.from.endpoint.node,
                input: link.from.endpoint.tap,
              },
            ]
          : upstream;
      return traces.flatMap((trace) => {
        if (trace.kind !== "output" && trace.kind !== "tapValue") return [];
        const ref =
          trace.kind === "output"
            ? trace.ref
            : { node: trace.node, port: trace.input };
        const drivers =
          trace.kind === "tapValue"
            ? solved.projectedInputs.filter(
                (constraint) =>
                  constraint.to.node === ref.node &&
                  constraint.to.port === ref.port,
              )
            : [];
        const type = solved.result.portTypeOf(
          ref.node,
          trace.kind === "output" ? "output" : "input",
          ref.port,
        );
        const side = trace.kind === "output" ? "output" : "input";
        const fact = solved.result.listCountFactOf(ref.node, side, ref.port);
        const producers =
          drivers.length > 0
            ? drivers
            : type === undefined
              ? []
              : [
                  {
                    type,
                    itemCount: solved.result.itemCountOf(
                      ref.node,
                      trace.kind === "output" ? "output" : "input",
                      ref.port,
                    ),
                    ...(fact?.kind === "estimate"
                      ? { itemCountEstimate: fact }
                      : {}),
                    countFiles: solved.result.listCountFilesOf(
                      ref.node,
                      side,
                      ref.port,
                    ),
                    countEstimateRead: solved.result.listCountEstimateReadOf(
                      ref.node,
                      side,
                      ref.port,
                    ),
                    variableSource: solved.variableSources.get(ref.node)!,
                  },
                ];
        return producers.flatMap((producer) => {
          const projected = projectTypeThroughRegionInputs(
            document,
            resolve,
            link,
            producer.type,
          );
          const itemCount =
            projected === producer.type
              ? producer.itemCount
              : cardinalityOf(projected) === "scalar"
                ? 1
                : undefined;
          types.set(link.identity, projected);
          return targets.map((to) => ({
            type: projected,
            ...(itemCount === undefined ? {} : { itemCount }),
            ...(projected !== producer.type
              ? {}
              : {
                  ...(producer.itemCountEstimate === undefined
                    ? {}
                    : { itemCountEstimate: producer.itemCountEstimate }),
                  countFiles: producer.countFiles,
                  countEstimateRead: producer.countEstimateRead,
                }),
            to,
            identity: link.identity,
            label: `projected ${JSON.stringify(link.identity)}`,
            variableSource: producer.variableSource,
          }));
        });
      });
    });
  };
  const boundaryTypesOf = (
    owner: OccurrenceRef | undefined,
    effective: EffectiveOccurrenceTopology | undefined,
  ): NonNullable<SolveOptions["boundaryTypes"]> => {
    const at = owner === undefined ? undefined : resolveOwner(document, owner);
    // A region can change cardinality at a wall. Its item deliveries are
    // projected separately; its outer types are not body port constraints.
    if (
      at === undefined ||
      at.node.region !== undefined ||
      effective === undefined
    )
      return [];
    return effective.projectedParentLinks.flatMap(({ from, to }) => {
      if (
        from.graphId !== at.bodyGraph.id ||
        !isPortEndpoint(from.endpoint) ||
        !isPortEndpoint(to.endpoint) ||
        to.instancePath.length >= at.bodyPath.length
      )
        return [];
      // A consumer can constrain the producer, but not with a type it learned
      // from that same delivery (the producer's input may be detached inside).
      const consumer = solveProjectionGraph(
        to.graphId,
        to.instancePath,
        to.endpoint,
      );
      const type = consumer?.result.portTypeOf(
        to.endpoint.node,
        "input",
        to.endpoint.port,
      );
      return type === undefined
        ? []
        : [{ ...from.endpoint, side: "output" as const, type }];
    });
  };
  const outputListCountFactOf = (
    graph: GraphDef,
    path: readonly NodeId[],
    nodeId: NodeId,
    port: string,
    files?: Set<string>,
    estimate?: { read: boolean },
  ): ListCountFact | undefined => {
    const node = graph.nodes[nodeId];
    const childId = node && subgraphDefIdOf(node.type);
    const child = childId === undefined ? undefined : document.graphs[childId];
    const item =
      child?.boundary &&
      boundaryItems(child.boundary, "outputs").find((item) => item.id === port);
    if (!node || node.region || !child || !item) return undefined;
    const owner = { instancePath: path, node: nodeId };
    const resolved = resolveOccurrenceLinkEndpoint(
      document,
      resolve,
      owner,
      {
        kind: "boundary",
        occurrence: owner,
        address: { port: asPortId(item.id) },
        route: [{ graph: child.id, boundaryId: item.id, binding: item.binds }],
      },
      "from",
    ).endpoint;
    if (resolved === undefined) return undefined;
    const producer = solveProjectionGraph(
      resolved.graphId,
      resolved.instancePath,
    );
    if (producer === undefined) return undefined;
    if (isWidgetTapRef(resolved.endpoint)) {
      const count = producer.result.listCountFactOf(
        resolved.endpoint.node,
        "input",
        resolved.endpoint.tap,
      );
      for (const digest of producer.result.listCountFilesOf(
        resolved.endpoint.node,
        "input",
        resolved.endpoint.tap,
      ))
        files?.add(digest);
      if (estimate !== undefined)
        estimate.read ||= producer.result.listCountEstimateReadOf(
          resolved.endpoint.node,
          "input",
          resolved.endpoint.tap,
        );
      if (count !== undefined) return count;
    }
    const counts = traceEndpointAll(
      producer.graph,
      resolved.endpoint,
      buildRerouteIndex(producer.graph),
    ).map((trace) => {
      const source =
        trace.kind === "output"
          ? { ...trace.ref, side: "output" as const }
          : trace.kind === "tapValue"
            ? { node: trace.node, port: trace.input, side: "input" as const }
            : undefined;
      if (source === undefined) return undefined;
      const count = producer.result.listCountFactOf(
        source.node,
        source.side,
        source.port,
      );
      for (const digest of producer.result.listCountFilesOf(
        source.node,
        source.side,
        source.port,
      ))
        files?.add(digest);
      if (estimate !== undefined)
        estimate.read ||= producer.result.listCountEstimateReadOf(
          source.node,
          source.side,
          source.port,
        );
      return count;
    });
    return combineListCountFacts(counts);
  };
  const outputListCountOf =
    (
      graph: GraphDef,
      path: readonly NodeId[],
    ): NonNullable<SolveOptions["outputListCountOf"]> =>
    (node, port) => {
      const fact = outputListCountFactOf(graph, path, node, port);
      return fact?.kind === "known" ? fact.count : undefined;
    };
  const outputListCountEstimateOf =
    (
      graph: GraphDef,
      path: readonly NodeId[],
    ): NonNullable<SolveOptions["outputListCountEstimateOf"]> =>
    (node, port) => {
      if (subgraphDefIdOf(graph.nodes[node]?.type ?? "") === undefined)
        return options.estimateOf?.(path, node, port);
      const fact = outputListCountFactOf(graph, path, node, port);
      return fact?.kind === "estimate" ? fact : undefined;
    };
  const outputListCountFilesOf =
    (
      graph: GraphDef,
      path: readonly NodeId[],
    ): NonNullable<SolveOptions["outputListCountFilesOf"]> =>
    (node, port) => {
      const files = new Set<string>();
      outputListCountFactOf(graph, path, node, port, files);
      return [...files];
    };
  const outputListCountEstimateReadOf =
    (
      graph: GraphDef,
      path: readonly NodeId[],
    ): NonNullable<SolveOptions["outputListCountEstimateReadOf"]> =>
    (node, port) => {
      const estimate = { read: false };
      outputListCountFactOf(graph, path, node, port, undefined, estimate);
      return estimate.read;
    };
  const solveProjectionGraph = (
    sourceGraphId: string,
    instancePath: readonly NodeId[],
    withoutDriver?: PortRef,
  ): ProjectionSolve | undefined => {
    const key = JSON.stringify([
      sourceGraphId,
      instancePath,
      withoutDriver?.node,
      withoutDriver?.port,
    ]);
    const cached = cache.get(key);
    if (cached !== undefined) return cached;
    const graph = document.graphs[sourceGraphId];
    if (graph === undefined) return undefined;
    const owner =
      instancePath.length === 0
        ? undefined
        : {
            instancePath: instancePath.slice(0, -1),
            node: instancePath[instancePath.length - 1]!,
          };
    const effective =
      owner === undefined
        ? undefined
        : effectiveOccurrenceTopology(document, resolve, owner);
    const occurrenceView = occurrenceDynamicView(
      document,
      resolve,
      instancePath,
      document.root,
      resolveDocumentNode,
    );
    const solveGraph: GraphDef = {
      ...graph,
      reroutes: effective?.bodyGraph.reroutes ?? graph.reroutes,
      nodes: Object.fromEntries(
        Object.entries(graph.nodes).map(([id, node]) => {
          const dynamic = occurrenceView?.dynamic.get(id);
          const values = occurrenceView?.values.get(id);
          return [
            id,
            dynamic === undefined && values === undefined
              ? node
              : {
                  ...node,
                  ...(values !== undefined ? { values } : {}),
                  ...(dynamic !== undefined ? { dynamic } : {}),
                },
          ];
        }),
      ),
      links:
        effective === undefined
          ? graph.links
          : (Object.fromEntries(
              effective.links.map((link, index) => [
                `__projection_solve_${index}`,
                {
                  id: `__projection_solve_${index}` as LinkId,
                  from: link.from.endpoint,
                  to: link.to.endpoint,
                },
              ]),
            ) as GraphDef["links"]),
      nets: effective === undefined ? graph.nets : {},
    };
    const baseConnectivity = buildGraphConnectivity(solveGraph);
    const projectedInputs = constraintsOf(effective, graph.id);
    const projectedInputKeys = new Map<string, Set<string>>();
    const projectedOutputKeys = new Map<string, Set<string>>();
    for (const constraint of projectedInputs) {
      const keys =
        projectedInputKeys.get(constraint.to.node) ?? new Set<string>();
      keys.add(constraint.to.port);
      projectedInputKeys.set(constraint.to.node, keys);
    }
    for (const link of effective?.projectedParentLinks ?? []) {
      if (
        link.from.graphId === graph.id &&
        isPortEndpoint(link.from.endpoint)
      ) {
        const keys =
          projectedOutputKeys.get(link.from.endpoint.node) ?? new Set<string>();
        keys.add(link.from.endpoint.port);
        projectedOutputKeys.set(link.from.endpoint.node, keys);
      }
      if (link.to.graphId === graph.id && isPortEndpoint(link.to.endpoint)) {
        const keys =
          projectedInputKeys.get(link.to.endpoint.node) ?? new Set<string>();
        keys.add(link.to.endpoint.port);
        projectedInputKeys.set(link.to.endpoint.node, keys);
      }
    }
    const connectivityOf = (nodeId: NodeId) => {
      const base = baseConnectivity(nodeId);
      return {
        isWidgetTapConnected: (port: string) =>
          base.isWidgetTapConnected?.(port) ?? false,
        isInputConnected: (port: string) =>
          projectedInputKeys.get(nodeId)?.has(port) ||
          base.isInputConnected(port),
        isOutputConnected: (port: string, kind?: "port" | "tap") =>
          (kind !== "tap" && projectedOutputKeys.get(nodeId)?.has(port)) ||
          base.isOutputConnected(port, kind),
        inputPorts: () => [
          ...new Set([
            ...(base.inputPorts?.() ?? []),
            ...(projectedInputKeys.get(nodeId) ?? []),
          ]),
        ],
        outputPorts: () => [
          ...new Set([
            ...(base.outputPorts?.() ?? []),
            ...(projectedOutputKeys.get(nodeId) ?? []),
          ]),
        ],
      };
    };
    const keepDriver = (to: LinkEndpoint) =>
      !isPortEndpoint(to) ||
      to.node !== withoutDriver?.node ||
      to.port !== withoutDriver.port;
    const constraints =
      withoutDriver === undefined
        ? projectedInputs
        : projectedInputs.filter(({ to }) => keepDriver(to));
    // With no occurrence around it, a node's wiring is the graph's own, so the wires that changed name every node to prepare again.
    const keeping =
      options.kept !== undefined &&
      effective === undefined &&
      withoutDriver === undefined &&
      projectedInputs.length === 0
        ? options.kept
        : undefined;
    const before = keeping?.prior(sourceGraphId);
    const touched =
      before === undefined ? undefined : wireTouchedNodes(before.wires, graph);
    const result = solveGraphTypes(
      withoutDriver === undefined
        ? solveGraph
        : {
            ...solveGraph,
            links: Object.fromEntries(
              Object.entries(solveGraph.links).filter(([, link]) =>
                keepDriver(link.to),
              ),
            ),
            nets: Object.fromEntries(
              Object.entries(solveGraph.nets).map(([id, net]) => [
                id,
                { ...net, sinks: net.sinks.filter(keepDriver) },
              ]),
            ),
          },
      resolve,
      {
        ...(options.fileFacts === undefined
          ? {}
          : { fileFacts: options.fileFacts }),
        ...(keeping === undefined
          ? {}
          : {
              kept: {
                prior: before?.solve,
                touched: (node: NodeId) =>
                  touched === undefined ||
                  touched.all ||
                  touched.nodes.has(node),
                ...(touched === undefined ? {} : { touchedNodes: touched }),
                standardResolveNode: true,
                out: (solve: SolveKeep) =>
                  keeping.out(sourceGraphId, {
                    wires: graphWiresOf(graph),
                    solve,
                  }),
              },
            }),
        resolveNode: (node) => resolveDocumentNode(sourceGraphId, node),
        connectivityOf,
        projectedInputs: constraints,
        boundaryTypes: boundaryTypesOf(owner, effective),
        outputListCountOf: outputListCountOf(solveGraph, instancePath),
        outputListCountEstimateOf: outputListCountEstimateOf(
          solveGraph,
          instancePath,
        ),
        outputListCountFilesOf: outputListCountFilesOf(
          solveGraph,
          instancePath,
        ),
        outputListCountEstimateReadOf: outputListCountEstimateReadOf(
          solveGraph,
          instancePath,
        ),
      },
    );
    const variableSources = new Map(
      Object.keys(solveGraph.nodes).map((nodeId) => [
        asNodeId(nodeId),
        Symbol(nodeId),
      ]),
    );
    const solved = {
      graph: solveGraph,
      result,
      projectedInputs: constraints.map((constraint, index) => ({
        ...constraint,
        type: result.projectedInputTypeOf(index) ?? constraint.type,
      })),
      variableSources,
    };
    cache.set(key, solved);
    return solved;
  };
  const incomingCardinalityOf = (
    graphId: string,
    instancePath: readonly NodeId[],
    nodeId: NodeId,
    port: string,
    source?: OuterSource,
  ): "list" | "scalar" | "unknown" => {
    if (source !== undefined) {
      const parents: NodeId[] = [];
      for (
        let parent = source.parent;
        parent !== undefined;
        parent = parent.parent
      )
        parents.unshift(parent.node.id);
      return (
        solveProjectionGraph(source.graph.id, [
          ...instancePath,
          nodeId,
          ...parents,
        ])?.result.incomingCardinalityOf(source.node.id, port) ?? "unknown"
      );
    }
    return (
      solveProjectionGraph(graphId, instancePath)?.result.incomingCardinalityOf(
        nodeId,
        port,
      ) ?? "unknown"
    );
  };
  const parentTypesOf = (
    topology: EffectiveOccurrenceTopology | undefined,
    graphId: string,
    owner?: OccurrenceRef,
  ) => {
    const graph = document.graphs[graphId];
    const instancePath =
      owner === undefined ? [] : [...owner.instancePath, owner.node];
    return {
      constraints: constraintsOf(topology, graphId),
      types,
      boundaryTypes: boundaryTypesOf(owner, topology),
      ...(graph === undefined
        ? {}
        : {
            outputListCountOf: outputListCountOf(graph, instancePath),
            outputListCountEstimateOf: outputListCountEstimateOf(
              graph,
              instancePath,
            ),
            outputListCountFilesOf: outputListCountFilesOf(graph, instancePath),
            outputListCountEstimateReadOf: outputListCountEstimateReadOf(
              graph,
              instancePath,
            ),
          }),
    };
  };
  return {
    /** No file facts, held estimates or last-run counts: its answers follow from the document and resolver alone. */
    fromDocumentAlone:
      options.fileFacts === undefined &&
      options.estimateOf === undefined &&
      options.fallbackCounts === undefined,
    constraintsOf,
    boundaryTypesOf,
    outputListCountOf,
    outputListCountEstimateOf,
    outputListCountFilesOf,
    outputListCountEstimateReadOf,
    types,
    solve: solveProjectionGraph,
    incomingCardinalityOf,
    parentTypesOf,
    /**
     * Drops every solve made so far. What a solve kept still asks this solver, so until then it holds the solve of every
     * graph and of every graph seen through a subgraph node; a later question is answered by solving again.
     */
    forget: () => {
      cache.clear();
    },
  };
}

/** Resolve parent producers outward for occurrence-local solving and boundary display. */
export function projectedParentTypes(
  document: WorkflowDocument,
  resolve: SchemaResolver,
  topology: EffectiveOccurrenceTopology | undefined,
  graphId: string,
  owner?: OccurrenceRef,
  options: OccurrenceSolveOptions = {},
) {
  return occurrenceTypeSolver(document, resolve, options).parentTypesOf(
    topology,
    graphId,
    owner,
  );
}

/** Solve one occurrence without sharing its incoming constraints with sibling instances. */
export function solveOccurrenceTypes(
  document: WorkflowDocument,
  resolve: SchemaResolver,
  graphId: string,
  instancePath: readonly NodeId[],
  options: OccurrenceSolveOptions = {},
): SolveResult | undefined {
  return occurrenceTypeSolver(document, resolve, options).solve(
    graphId,
    instancePath,
  )?.result;
}

/** Compile-time count decisions, separate from the workflow's stored counts. */
export type ListCountChoices = Readonly<
  Record<string, Readonly<Record<string, number>>>
>;

/** A lower estimate removes active outputs; a higher or unknown estimate cannot add them. */
export function estimatedListCountValues(
  document: WorkflowDocument,
  resolve: SchemaResolver,
  graphId: string,
  instancePath: readonly NodeId[],
  options: OccurrenceSolveOptions = {},
  recorded?: ListCountChoices,
): ReadonlyMap<string, Readonly<Record<string, number>>> {
  const result = new Map<string, Readonly<Record<string, number>>>();
  const graph = document.graphs[graphId];
  if (graph === undefined) return result;
  let view: ReturnType<typeof occurrenceDynamicView> | undefined;
  let solved: SolveResult | undefined;
  for (const node of Object.values(graph.nodes)) {
    const schema = resolve(node.type);
    if (schema === undefined) continue;
    const fields = inputsOf(schema).filter(
      (field) => field.listCountOf !== undefined,
    );
    if (fields.length === 0) continue;
    view ??= occurrenceDynamicView(
      document,
      resolve,
      instancePath,
      instancePath.length === 0 ? graphId : document.root,
    );
    const saved =
      document.occurrenceListCounts?.[
        occurrenceKey({ instancePath, node: node.id })
      ];
    const values =
      saved?.graphId === graphId
        ? { ...(view.values.get(node.id) ?? node.values), ...saved.counts }
        : (view.values.get(node.id) ?? node.values);
    const replay = recorded?.[occurrenceKey({ instancePath, node: node.id })];
    const counts: Record<string, number> = {};
    for (const field of fields) {
      const stored =
        values[field.id] ??
        (field.widget && effectiveWidgetDefault(field.widget));
      let count = replay?.[field.id];
      if (recorded === undefined) {
        solved ??= solveOccurrenceTypes(
          document,
          resolve,
          graphId,
          instancePath,
          options,
        );
        const fact = solved?.listCountFactOf(
          node.id,
          "input",
          field.listCountOf!,
        );
        // An unavailable file or disagreeing current estimates are not missing run summaries.
        const canFallback =
          fact === undefined &&
          !solved?.listCountEstimateReadOf(
            node.id,
            "input",
            field.listCountOf!,
          ) &&
          (solved?.listCountFilesOf(node.id, "input", field.listCountOf!)
            ?.length ?? 0) === 0;
        count =
          fact?.kind === "estimate"
            ? fact.count
            : canFallback
              ? options.fallbackCounts?.[
                  occurrenceKey({ instancePath, node: node.id })
                ]?.[field.id]
              : undefined;
      }
      if (
        typeof stored === "number" &&
        Number.isSafeInteger(stored) &&
        stored >= 0 &&
        count !== undefined &&
        Number.isSafeInteger(count) &&
        count >= 0 &&
        count < stored
      )
        counts[field.id] = count;
    }
    if (Object.keys(counts).length > 0) result.set(node.id, counts);
  }
  return result;
}
