/**
 * Companion values (architecture: "resolved-value display"): a link-driven
 * input's widget renders the value it WOULD execute with, read-only, in a
 * visually distinct propagated style. The stored dormant value underneath is
 * never touched (disconnect-returns-your-value).
 *
 * Two derivation sources, one display contract:
 * - literal: the chain ends at a stored field value, directly through a
 *   widget tap or through a primitive's known-value output - document-static,
 *   resolved here, ALWAYS exact (this is pure compile-machinery tracing, the
 *   same traceEndpoint the compiler lowers with; no execution involved).
 * - producer: the chain ends at a real node output - the value lives in an
 *   execution, so this module only names the (node, output) pair; the host
 *   resolves it against the tab's bound execution.
 *
 * Companion values are DERIVED state: never serialized, never part of the
 * modified-from-default signal, never consumed by compile/solve/replace.
 * Scope is deliberately limited to static memberless input ports because
 * dynamic member endpoints need an address-keyed row contract.
 */

import {
  boundaryItems,
  type GraphDef,
  type Json,
  type WorkflowDocument,
} from "./format/document.js";
import {
  asLinkId,
  asNodeId,
  asPortId,
  isPortEndpoint,
  isRerouteRef,
  isWidgetTapRef,
  portRefKey,
  sameEndpoint,
  type LinkEndpoint,
} from "./ids.js";
import { effectiveOccurrenceTopology } from "./compile/effective-topology.js";
import { occurrenceDynamicView } from "./compile/occurrence-view.js";
import { documentNodeResolver } from "./compile/compile.js";
import {
  innerConstructAddress,
  matchBoundaryItem,
} from "./compile/crossing.js";
import { subgraphDefIdOf } from "./invariants.js";
import {
  buildRerouteIndex,
  traceEndpoint,
  type RerouteIndex,
} from "./reroute.js";
import { noteWork } from "./work-counts.js";
import { outputsOf, type NodeSchema } from "./schema/model.js";
import { constructsOf } from "./schema/body.js";
import {
  buildGraphConnectivity,
  elabInputsOf,
  elaborateInterface,
  valueKeyOf,
} from "./schema/elaborate.js";
import { effectiveWidgetDefault } from "./schema/widget-defaults.js";

export type CompanionSource =
  /** Document-static literal (a stored field value) - always exact. */
  | { readonly kind: "literal"; readonly value: Json }
  /** Runtime producer: resolve against the bound execution. */
  | {
      readonly kind: "producer";
      readonly node: string;
      readonly output: string;
      readonly graphId?: string;
      readonly instancePath?: readonly string[];
    };

export interface CompanionOccurrence {
  readonly document: WorkflowDocument;
  readonly instancePath: readonly string[];
  /**
   * Occurrence graphs already prepared for this document and schema resolver.
   * Calls for many occurrences of one document share one, so a parent graph
   * that several subgraph nodes read from is prepared once.
   */
  readonly prepared?: CompanionPreparedGraphs;
}

type PreparedOccurrenceGraph = ReturnType<typeof companionOccurrenceGraph> & {
  readonly index: RerouteIndex;
};
export type CompanionPreparedGraphs = WeakMap<
  GraphDef,
  Map<string, PreparedOccurrenceGraph>
>;

/** node id -> input port id (== widget row valueKey for static inputs) -> source. */
export type CompanionSourceMap = ReadonlyMap<
  string,
  ReadonlyMap<string, CompanionSource>
>;

/** Schema-aware fallback for an unstored widget tap's effective value. */
export type CompanionTapValueResolver = (
  nodeId: string,
  inputId: string,
) => Json | undefined;

/**
 * A tap on a field its node declares inside a group, choice or type-led pin
 * but does not hold now (an option not chosen, a pin of another type): its
 * wire gives nothing, so the field's stored value is not what arrives.
 */
function tapGivesNothing(
  def: GraphDef,
  nodeId: string,
  tap: string,
  resolveSchema: ((nodeType: string) => NodeSchema | undefined) | undefined,
): boolean {
  const node = def.nodes[nodeId];
  const schema = node === undefined ? undefined : resolveSchema?.(node.type);
  if (node === undefined || schema === undefined) return false;
  if (
    ![...constructsOf(schema, node.dynamic).keys()].some((construct) =>
      tap.startsWith(`${construct}.`),
    )
  )
    return false;
  const elaborated = elaborateInterface(schema, node);
  return !elabInputsOf(elaborated).some((input) => valueKeyOf(input) === tap);
}

/** Walk `rootGraphId` down `instancePath` to locate the concrete body `GraphDef`. */
export function occurrenceGraphAt(
  document: WorkflowDocument,
  instancePath: readonly string[],
  rootGraphId: string = document.root,
): GraphDef | undefined {
  let current = document.graphs[rootGraphId];
  for (const callNodeId of instancePath) {
    const callNode = current?.nodes[callNodeId];
    const childId =
      callNode === undefined ? undefined : subgraphDefIdOf(callNode.type);
    if (childId === undefined) return undefined;
    current = document.graphs[childId];
  }
  return current;
}

/**
 * Canonical cross-boundary source walker: resolves an endpoint in one concrete
 * occurrence inward across subgraph input walls and outward across subgraph
 * output walls to any nesting depth.
 */
export function occurrenceSourceOf(
  document: WorkflowDocument,
  resolveSchema: (nodeType: string) => NodeSchema | undefined,
  at: {
    readonly graphId?: string;
    readonly instancePath: readonly string[];
    readonly endpoint: LinkEndpoint;
    readonly prepared?: CompanionPreparedGraphs;
    readonly resolveTapValue?: CompanionTapValueResolver;
  },
): CompanionSource | undefined {
  const def =
    (at.graphId !== undefined ? document.graphs[at.graphId] : undefined) ??
    occurrenceGraphAt(document, at.instancePath);
  if (def === undefined) return undefined;
  return companionSourceOf(
    def,
    at.endpoint,
    undefined,
    at.resolveTapValue,
    resolveSchema,
    {
      document,
      instancePath: at.instancePath,
      ...(at.prepared === undefined ? {} : { prepared: at.prepared }),
    },
  );
}

/** Resolve one endpoint through static literals and schema-declared identity outputs. */
export function companionSourceOf(
  def: GraphDef,
  from: LinkEndpoint,
  index?: RerouteIndex,
  resolveTapValue?: CompanionTapValueResolver,
  resolveSchema?: (nodeType: string) => NodeSchema | undefined,
  occurrence?: CompanionOccurrence,
): CompanionSource | undefined {
  return companionResolver(
    def,
    index,
    resolveTapValue,
    resolveSchema,
    occurrence,
  )(from);
}

function companionResolver(
  def: GraphDef,
  index?: RerouteIndex,
  resolveTapValue?: CompanionTapValueResolver,
  resolveSchema?: (nodeType: string) => NodeSchema | undefined,
  occurrence?: CompanionOccurrence,
): (from: LinkEndpoint) => CompanionSource | undefined {
  if (occurrence !== undefined && resolveSchema !== undefined) {
    const shared = withPrepared(occurrence);
    const resolveNode = documentNodeResolver(
      occurrence.document,
      resolveSchema,
    );
    const resolve = (
      graph: GraphDef,
      path: readonly string[],
      endpoint: LinkEndpoint,
      visited: ReadonlySet<string>,
    ): CompanionSource | undefined => {
      const key = JSON.stringify([graph.id, path, endpoint]);
      if (visited.has(key)) return undefined;
      const next = new Set([...visited, key]);
      const {
        def: effective,
        topology,
        index: idx,
      } = preparedOccurrenceGraph(graph, resolveSchema, shared, path);
      const target = isWidgetTapRef(endpoint)
        ? { node: endpoint.node, port: endpoint.tap }
        : endpoint;
      const projected =
        isWidgetTapRef(endpoint) || isRerouteRef(endpoint)
          ? topology?.projectedParentLinks.find(
              (link) =>
                link.to.graphId === graph.id &&
                JSON.stringify(link.to.instancePath) === JSON.stringify(path) &&
                sameEndpoint(link.to.endpoint, target),
            )
          : undefined;
      if (projected !== undefined) {
        const parent = occurrence.document.graphs[projected.from.graphId];
        return parent === undefined
          ? undefined
          : resolve(
              parent,
              projected.from.instancePath,
              projected.from.endpoint,
              next,
            );
      }
      if (isRerouteRef(endpoint)) {
        const driver = idx.driverOf.get(endpoint.reroute);
        return driver === undefined
          ? undefined
          : resolve(graph, path, driver.from, next);
      }
      const node = effective.nodes[endpoint.node];
      const schema = node && resolveNode(graph.id, node, path.map(asNodeId));
      if (node === undefined || schema === undefined) return undefined;
      if (isWidgetTapRef(endpoint)) {
        const port = portRefKey({ node: endpoint.node, port: endpoint.tap });
        const driver =
          idx.inputDriverOf.get(port)?.from ?? idx.netSourceOf.get(port);
        if (driver !== undefined) return resolve(graph, path, driver, next);
        const input = elabInputsOf(
          elaborateInterface(
            schema,
            node,
            buildGraphConnectivity(effective)(node.id),
            { promoteGhosts: false },
          ),
        ).find((item) => item.address.port === endpoint.tap);
        if (input === undefined) return undefined;
        const fallback =
          graph.id === def.id &&
          JSON.stringify(path) === JSON.stringify(occurrence.instancePath)
            ? resolveTapValue?.(node.id, endpoint.tap)
            : undefined;
        const stored = node.values[valueKeyOf(input)];
        const value =
          stored !== undefined
            ? stored
            : input.derivedValue !== undefined
              ? input.derivedValue
              : fallback !== undefined
                ? fallback
                : input.automatic !== undefined
                  ? input.automatic.value
                  : input.spec.widget === undefined
                    ? undefined
                    : effectiveWidgetDefault(input.spec.widget);
        return value === undefined ? undefined : { kind: "literal", value };
      }
      const childId = subgraphDefIdOf(node.type);
      const child =
        childId === undefined ? undefined : occurrence.document.graphs[childId];
      if (
        child !== undefined &&
        node.region === undefined &&
        node.mode !== "muted" &&
        node.mode !== "bypassed"
      ) {
        const match = matchBoundaryItem(
          boundaryItems(child.boundary, "outputs"),
          { port: endpoint.port },
        );
        if (!match.ok) return undefined;
        const binding = match.item.binds;
        let inner: LinkEndpoint | undefined =
          binding.viaReroute !== undefined
            ? { reroute: binding.viaReroute }
            : binding.kind === "widgetTap"
              ? { node: binding.node, tap: binding.tap }
              : binding.kind === "port"
                ? { node: binding.node, port: binding.port }
                : undefined;
        if (binding.kind === "construct") {
          const port = innerConstructAddress(
            child,
            binding,
            match.item.id,
            endpoint.port,
            (inner) =>
              resolveNode(child.id, inner, [...path, node.id].map(asNodeId)),
          );
          if (port !== undefined)
            inner = { node: binding.node, port: asPortId(port) };
        }
        return inner === undefined
          ? undefined
          : resolve(child, [...path, node.id], inner, next);
      }
      const knownInput = outputsOf(schema).find(
        (output) => output.id === endpoint.port,
      )?.knownValue?.input;
      return knownInput === undefined
        ? {
            kind: "producer",
            node: endpoint.node,
            output: endpoint.port,
            graphId: graph.id,
            instancePath: path,
          }
        : resolve(
            graph,
            path,
            { node: endpoint.node, tap: asPortId(knownInput) },
            next,
          );
    };
    return (from) => resolve(def, occurrence.instancePath, from, new Set());
  }
  const idx = index ?? buildRerouteIndex(def);
  const resolve = (
    endpoint: LinkEndpoint,
    visited: Set<string>,
  ): CompanionSource | undefined => {
    const trace = traceEndpoint(def, endpoint, idx);
    if (trace.kind === "tapValue") {
      if (tapGivesNothing(def, trace.node, trace.input, resolveSchema))
        return undefined;
      const stored = def.nodes[trace.node]?.values?.[trace.input];
      const value =
        stored !== undefined
          ? stored
          : resolveTapValue?.(trace.node, trace.input);
      return value === undefined ? undefined : { kind: "literal", value };
    }
    if (trace.kind !== "output") return undefined;
    const node = def.nodes[trace.ref.node];
    const schema = node === undefined ? undefined : resolveSchema?.(node.type);
    const knownInput =
      schema === undefined
        ? undefined
        : outputsOf(schema).find((output) => output.id === trace.ref.port)
            ?.knownValue?.input;
    if (knownInput === undefined) {
      return { kind: "producer", node: trace.ref.node, output: trace.ref.port };
    }
    const key = `${trace.ref.node}\u0000${trace.ref.port}`;
    if (visited.has(key)) return undefined;
    visited.add(key);
    return resolve(
      { node: trace.ref.node, tap: asPortId(knownInput) },
      visited,
    );
  };
  return (from) => resolve(from, new Set());
}

const withPrepared = (
  occurrence: CompanionOccurrence,
): CompanionOccurrence & { readonly prepared: CompanionPreparedGraphs } =>
  occurrence.prepared === undefined
    ? { ...occurrence, prepared: new WeakMap() }
    : (occurrence as CompanionOccurrence & {
        readonly prepared: CompanionPreparedGraphs;
      });

function preparedOccurrenceGraph(
  graph: GraphDef,
  resolveSchema: (type: string) => NodeSchema | undefined,
  occurrence: CompanionOccurrence & {
    readonly prepared: CompanionPreparedGraphs;
  },
  path: readonly string[],
): PreparedOccurrenceGraph {
  const pathKey = JSON.stringify(path);
  let occurrences = occurrence.prepared.get(graph);
  if (occurrences === undefined)
    occurrence.prepared.set(graph, (occurrences = new Map()));
  let prepared = occurrences.get(pathKey);
  if (prepared === undefined) {
    const effective = companionOccurrenceGraph(graph, resolveSchema, {
      document: occurrence.document,
      instancePath: path,
    });
    prepared = { ...effective, index: buildRerouteIndex(effective.def) };
    occurrences.set(pathKey, prepared);
  }
  return prepared;
}

/** Ephemeral values and topology for companion tracing in one concrete occurrence. */
export function companionOccurrenceGraph(
  def: GraphDef,
  resolveSchema: (type: string) => NodeSchema | undefined,
  occurrence: CompanionOccurrence,
) {
  const { document, instancePath } = occurrence;
  const view = occurrenceDynamicView(document, resolveSchema, instancePath);
  const topology =
    instancePath.length === 0
      ? undefined
      : effectiveOccurrenceTopology(document, resolveSchema, {
          instancePath: instancePath.slice(0, -1).map(asNodeId),
          node: asNodeId(instancePath.at(-1)!),
        });
  return {
    topology,
    def: {
      ...def,
      nodes: Object.fromEntries(
        Object.entries(def.nodes).map(([id, node]) => [
          id,
          {
            ...node,
            values: view.values.get(id) ?? node.values,
            ...(view.dynamic.get(id) === undefined
              ? {}
              : { dynamic: view.dynamic.get(id)! }),
          },
        ]),
      ),
      ...(topology === undefined
        ? {}
        : {
            links: Object.fromEntries(
              topology.links.map((link, ordinal) => {
                const id = asLinkId(`companion${ordinal}`);
                return [
                  id,
                  { id, from: link.from.endpoint, to: link.to.endpoint },
                ];
              }),
            ),
            nets: {},
          }),
    } satisfies GraphDef,
  };
}

/**
 * Resolve every link/net-driven static input port of `def` to its companion
 * source. Pure and total: malformed references (missing nodes,
 * undriven chains, cycles) simply yield no companion - this is display
 * derivation, diagnostics belong to invariants/compile.
 */
export function companionSourcesOf(
  def: GraphDef,
  index?: RerouteIndex,
  resolveTapValue?: CompanionTapValueResolver,
  resolveSchema?: (nodeType: string) => NodeSchema | undefined,
  occurrence?: CompanionOccurrence,
): CompanionSourceMap {
  noteWork("wiringIndexes");
  const shared =
    occurrence === undefined ? undefined : withPrepared(occurrence);
  const resolveFrom = companionResolver(
    def,
    index,
    resolveTapValue,
    resolveSchema,
    shared,
  );
  if (shared !== undefined && resolveSchema !== undefined) {
    const { def: effective, topology } = preparedOccurrenceGraph(
      def,
      resolveSchema,
      shared,
      shared.instancePath,
    );
    const targets = [
      ...Object.values(effective.links).flatMap((link) =>
        isPortEndpoint(link.to) ? [link.to] : [],
      ),
      ...Object.values(effective.nets).flatMap((net) => net.sinks),
      ...(topology?.projectedParentLinks.flatMap((link) =>
        link.to.graphId === def.id &&
        JSON.stringify(link.to.instancePath) ===
          JSON.stringify(shared.instancePath) &&
        isPortEndpoint(link.to.endpoint)
          ? [link.to.endpoint]
          : [],
      ) ?? []),
    ];
    const out = new Map<string, Map<string, CompanionSource>>();
    for (const target of targets) {
      const source = resolveFrom({ node: target.node, tap: target.port });
      if (source === undefined) continue;
      let ports = out.get(target.node);
      if (ports === undefined) out.set(target.node, (ports = new Map()));
      ports.set(target.port, source);
    }
    return out;
  }
  const out = new Map<string, Map<string, CompanionSource>>();
  const put = (
    nodeId: string,
    portId: string,
    source: CompanionSource,
  ): void => {
    let ports = out.get(nodeId);
    if (!ports) out.set(nodeId, (ports = new Map()));
    ports.set(portId, source);
  };
  for (const link of Object.values(def.links)) {
    const to = link.to;
    if (!isPortEndpoint(to)) continue;
    if (def.nodes[to.node] === undefined) continue;
    const source = resolveFrom(link.from);
    if (source !== undefined) put(to.node, to.port, source);
  }
  // Nets drive inputs exactly like links; their source may itself expose a
  // schema-declared primitive identity value.
  for (const net of Object.values(def.nets ?? {})) {
    const source = resolveFrom(net.source);
    if (source === undefined) continue;
    for (const sink of net.sinks) {
      if (def.nodes[sink.node] === undefined) continue;
      put(sink.node, sink.port, source);
    }
  }
  return out;
}
