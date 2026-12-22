/**
 * Companion values (architecture: "resolved-value display"): a link-driven
 * input's widget renders the value it WOULD execute with, read-only, in a
 * visually distinct propagated style. The stored dormant value underneath is
 * never touched (disconnect-returns-your-value).
 *
 * Two derivation sources, one display contract:
 * - literal: the chain ends at a stored field value, directly through a
 *   widget tap or through a primitive's known-value output - document-static,
 *   resolved here, ALWAYS exact (no execution involved).
 * - producer: the chain ends at a real node output - the value lives in an
 *   execution, so this module only names the (node, output) pair; the host
 *   resolves it against the tab's bound execution.
 *
 * One walker per document version traces every value, in one concrete
 * occurrence of its graph, so each use of a subgraph gets its own answer.
 *
 * Companion values are DERIVED state: never serialized, never part of the
 * modified-from-default signal, never consumed by compile/solve/replace.
 * Scope is deliberately limited to static memberless input ports because
 * dynamic member endpoints need an address-keyed row contract.
 */

import { boundaryItems, type GraphDef, type Json, type NodeData, type WorkflowDocument } from './format/document.js'
import { asLinkId, asNodeId, asPortId, isPortEndpoint, isRerouteRef, isWidgetTapRef, portRefKey, sameEndpoint, type LinkEndpoint } from './ids.js'
import { effectiveOccurrenceTopology } from './compile/effective-topology.js'
import { occurrenceDynamicView } from './compile/occurrence-view.js'
import { documentNodeResolver } from './compile/compile.js'
import { innerConstructAddress, matchBoundaryItem } from './compile/crossing.js'
import { occurrenceGraphDepth, subgraphDefIdOf } from './invariants.js'
import { buildRerouteIndex, type RerouteIndex } from './reroute.js'
import { noteWork } from './work-counts.js'
import { outputsOf, type InputSpec, type NodeSchema } from './schema/model.js'
import { buildGraphConnectivity, elabInputsOf, elabOutputsOf, elaborateInterface, valueKeyOf } from './schema/elaborate.js'
import { effectiveWidgetDefault } from './schema/widget-defaults.js'
import { convertNumber, convertsNumber, numericAtom } from './schema/numeric-conversion.js'

export type CompanionSource =
  /** Document-static literal (a stored field value) - always exact. */
  | { readonly kind: 'literal'; readonly value: Json }
  /** Runtime producer: resolve against the bound execution. */
  | { readonly kind: 'producer'; readonly node: string; readonly output: string; readonly graphId?: string; readonly instancePath?: readonly string[]; readonly conversions?: readonly InputSpec[] }

/** Recorded and estimated outputs are still in the producer's domain. */
export function deliveredProducerValue(source: Extract<CompanionSource, { kind: 'producer' }>, value: Json | undefined): Json | undefined {
  if (source.conversions) for (const target of source.conversions) value = convertNumber(value, target)
  return value
}

/** node id -> input port id (== widget row valueKey for static inputs) -> source. */
export type CompanionSourceMap = ReadonlyMap<string, ReadonlyMap<string, CompanionSource>>

/** A caller's effective value for an unstored field, where the schema alone does not settle it. */
export type OccurrenceTapValue = (place: OccurrencePlace, nodeId: string, inputId: string) => Json | undefined

/** One concrete occurrence of a graph: the subgraph nodes entered from the root to reach it. */
export interface OccurrencePlace {
  readonly graphId: string
  readonly instancePath: readonly string[]
}

/**
 * The occurrence of `graphId` that encloses `place`, such as the subgraph
 * node's graph for a value that node owns and an inner node shows; `place`
 * itself when its path does not pass through that graph.
 */
export function enclosingOccurrence(document: WorkflowDocument, place: OccurrencePlace, graphId: string): OccurrencePlace {
  if (place.graphId === graphId) return place
  const depth = occurrenceGraphDepth(document, { instancePath: place.instancePath.map(asNodeId), node: asNodeId('') }, graphId)
  return depth === undefined || depth > place.instancePath.length ? place : { graphId, instancePath: place.instancePath.slice(0, depth) }
}

/** A node as one occurrence holds it: the values and choices it has there, and its schema there. */
export interface OccurrenceNode {
  readonly graph: GraphDef
  readonly node: NodeData
  readonly schema: NodeSchema
}

/**
 * Traces values through the concrete occurrences of one document. A wire
 * into a subgraph's input continues in the occurrence that holds the
 * subgraph node, and a wire from a subgraph node's output continues inside
 * that node's body, to any depth, so a node reads the same source however its
 * subgraph is shown. Every display that follows a value across a subgraph
 * wall goes through this walker.
 */
export interface OccurrenceWalker {
  readonly document: WorkflowDocument
  /** Where the value at `endpoint` in one occurrence comes from. */
  readonly sourceOf: (at: OccurrencePlace & { readonly endpoint: LinkEndpoint }, tapValue?: OccurrenceTapValue) => CompanionSource | undefined
  /** The source, and the field or output it was read from, which may lie in another occurrence. */
  readonly traceOf: (at: OccurrencePlace & { readonly endpoint: LinkEndpoint }, tapValue?: OccurrenceTapValue) => OccurrenceTrace | undefined
  /** What a wire brings to one input in one occurrence; undefined when no wire feeds it there. */
  readonly arrivingAt: (at: OccurrencePlace & { readonly nodeId: string; readonly inputId: string },
    tapValue?: OccurrenceTapValue) => { readonly trace: OccurrenceTrace | undefined } | undefined
  /** Every wired input of one occurrence of a graph, by node and port. */
  readonly sourcesOf: (place: OccurrencePlace, tapValue?: OccurrenceTapValue) => CompanionSourceMap
  /** One node with its values, choices and schema in one occurrence. */
  readonly nodeOf: (at: OccurrencePlace & { readonly nodeId: string }) => OccurrenceNode | undefined
  /** One occurrence of a graph: its nodes with their values and choices there, and the wires that reach them there. */
  readonly graphOf: (place: OccurrencePlace) => GraphDef | undefined
}

/** A traced value and the place it was read: a field's own value, or a node output. */
export interface OccurrenceTrace {
  readonly source: CompanionSource
  readonly numericType?: 'INT' | 'FLOAT'
  readonly origin: OccurrencePlace & { readonly node: string } & ({ readonly input: string } | { readonly output: string })
}

const walkers = new WeakMap<WorkflowDocument, WeakMap<object, OccurrenceWalker>>()

/**
 * The walker for one document and schema resolver. Documents are replaced
 * on every edit, so one walker serves every reader of a document version and
 * prepares each occurrence graph once.
 */
export function occurrenceWalker(
  document: WorkflowDocument,
  resolveSchema: (nodeType: string) => NodeSchema | undefined,
): OccurrenceWalker {
  let byResolver = walkers.get(document)
  if (byResolver === undefined) walkers.set(document, byResolver = new WeakMap())
  let walker = byResolver.get(resolveSchema)
  if (walker === undefined) byResolver.set(resolveSchema, walker = createWalker(document, resolveSchema))
  return walker
}

function createWalker(document: WorkflowDocument, resolveSchema: (nodeType: string) => NodeSchema | undefined): OccurrenceWalker {
  const prepared = new Map<GraphDef, Map<string, PreparedOccurrenceGraph>>()
  const preparedAt = (graph: GraphDef, path: readonly string[]): PreparedOccurrenceGraph => {
    const pathKey = JSON.stringify(path)
    let occurrences = prepared.get(graph)
    if (occurrences === undefined) prepared.set(graph, occurrences = new Map())
    let found = occurrences.get(pathKey)
    if (found === undefined) {
      const effective = occurrenceGraph(document, graph, resolveSchema, path)
      found = { ...effective, index: buildRerouteIndex(effective.def) }
      occurrences.set(pathKey, found)
    }
    return found
  }
  const resolveNode = documentNodeResolver(document, resolveSchema)
  const nodeOf = (graph: GraphDef, path: readonly string[], nodeId: string) => {
    const at = preparedAt(graph, path)
    const node = at.def.nodes[nodeId]
    const schema = node && resolveNode(graph.id, node, path.map(asNodeId))
    return node === undefined || schema === undefined ? undefined : { prepared: at, node, schema }
  }
  const resolve = (graph: GraphDef, path: readonly string[], endpoint: LinkEndpoint, tapValue: OccurrenceTapValue | undefined,
    visited: ReadonlySet<string>): OccurrenceTrace | undefined => {
    const key = JSON.stringify([graph.id, path, endpoint])
    if (visited.has(key)) return undefined
    const next = new Set([...visited, key])
    const { def: effective, topology, index: idx } = preparedAt(graph, path)
    const target = isWidgetTapRef(endpoint) ? { node: endpoint.node, port: endpoint.tap } : endpoint
    const projected = isWidgetTapRef(endpoint) || isRerouteRef(endpoint)
      ? topology?.projectedParentLinks.find((link) => link.to.graphId === graph.id &&
        JSON.stringify(link.to.instancePath) === JSON.stringify(path) && sameEndpoint(link.to.endpoint, target))
      : undefined
    const fromParent = () => {
      const parent = projected && document.graphs[projected.from.graphId]
      return !projected || !parent ? undefined : resolve(parent, projected.from.instancePath, projected.from.endpoint, tapValue, next)
    }
    if (isRerouteRef(endpoint)) {
      if (projected) return fromParent()
      const driver = idx.driverOf.get(endpoint.reroute)
      return driver === undefined ? undefined : resolve(graph, path, driver.from, tapValue, next)
    }
    const node = effective.nodes[endpoint.node]
    if (node === undefined) return undefined
    const place = { graphId: graph.id, instancePath: path }
    if (isWidgetTapRef(endpoint)) {
      const port = portRefKey({ node: endpoint.node, port: endpoint.tap })
      const driver = idx.inputDriverOf.get(port)?.from ?? idx.netSourceOf.get(port)
      const incoming = projected ? fromParent() : driver && resolve(graph, path, driver, tapValue, next)
      if ((driver || projected) && !incoming?.numericType) return incoming
      const schema = nodeOf(graph, path, endpoint.node)?.schema
      // A field of a node whose schema is unknown holds what is stored under its own name.
      const input = schema === undefined ? undefined
        : elabInputsOf(elaborateInterface(schema, node, buildGraphConnectivity(effective)(node.id), { promoteGhosts: false }))
          .find((item) => item.address.port === endpoint.tap)
      if (schema !== undefined && input === undefined) return incoming
      const numericType = input && numericAtom(input.spec.type)
      if (incoming) {
        if (!input || !numericType || !convertsNumber(incoming.numericType, input.spec.type)) return incoming
        if (incoming.source.kind === 'producer') {
          const conversions = [...incoming.source.conversions ?? [], input.spec]
          return { ...incoming, numericType, source: { ...incoming.source, conversions } }
        }
        const value = convertNumber(incoming.source.value, input.spec)
        return value === undefined ? undefined : { ...incoming, numericType, source: { kind: 'literal', value } }
      }
      const fallback = tapValue?.(place, node.id, endpoint.tap)
      const stored = node.values[input === undefined ? endpoint.tap : valueKeyOf(input)]
      const value = stored !== undefined ? stored : input?.derivedValue !== undefined ? input.derivedValue : fallback !== undefined ? fallback
        : input?.automatic !== undefined ? input.automatic.value
        : input?.spec.widget === undefined ? undefined : effectiveWidgetDefault(input.spec.widget)
      return value === undefined ? undefined : { ...(numericType ? { numericType } : {}), source: { kind: 'literal', value }, origin: { ...place, node: node.id, input: endpoint.tap } }
    }
    const childId = subgraphDefIdOf(node.type)
    const child = childId === undefined ? undefined : document.graphs[childId]
    if (child !== undefined && node.region === undefined && node.mode !== 'muted' && node.mode !== 'bypassed') {
      const match = matchBoundaryItem(boundaryItems(child.boundary, 'outputs'), { port: endpoint.port })
      if (!match.ok) return undefined
      const binding = match.item.binds
      let inner: LinkEndpoint | undefined = binding.viaReroute !== undefined ? { reroute: binding.viaReroute }
        : binding.kind === 'widgetTap' ? { node: binding.node, tap: binding.tap }
        : binding.kind === 'port' ? { node: binding.node, port: binding.port }
        : undefined
      if (binding.kind === 'construct') {
        const port = innerConstructAddress(child, binding, match.item.id, endpoint.port,
          (inner) => resolveNode(child.id, inner, [...path, node.id].map(asNodeId)))
        if (port !== undefined) inner = { node: binding.node, port: asPortId(port) }
      }
      return inner === undefined ? undefined : resolve(child, [...path, node.id], inner, tapValue, next)
    }
    // An output of a node whose schema is unknown is still that node's own value.
    const schema = nodeOf(graph, path, endpoint.node)?.schema
    const output = schema && (outputsOf(schema).find((output) => output.id === endpoint.port)
      ?? elabOutputsOf(elaborateInterface(schema, node, buildGraphConnectivity(effective)(node.id), { promoteGhosts: false }))
        .find((item) => item.address.port === endpoint.port && item.wireable !== false && item.kept === undefined)?.spec)
    const knownInput = output?.knownValue?.input
    const numericType = output && numericAtom(output.type)
    return knownInput === undefined
      ? { ...(numericType ? { numericType } : {}), source: { kind: 'producer', node: endpoint.node, output: endpoint.port, graphId: graph.id, instancePath: path },
        origin: { ...place, node: endpoint.node, output: endpoint.port } }
      : resolve(graph, path, { node: endpoint.node, tap: asPortId(knownInput) }, tapValue, next)
  }
  const traceOf: OccurrenceWalker['traceOf'] = ({ graphId, instancePath, endpoint }, tapValue) => {
    const graph = document.graphs[graphId]
    return graph === undefined ? undefined : resolve(graph, instancePath, endpoint, tapValue, new Set())
  }
  return {
    document,
    traceOf,
    sourceOf: (at, tapValue) => traceOf(at, tapValue)?.source,
    arrivingAt: (at, tapValue) => {
      const graph = document.graphs[at.graphId]
      if (graph === undefined) return undefined
      const { index, topology } = preparedAt(graph, at.instancePath)
      const port = portRefKey({ node: asNodeId(at.nodeId), port: asPortId(at.inputId) })
      const fed = index.inputDriverOf.has(port) || index.netSourceOf.has(port) || topology?.projectedParentLinks.some((link) =>
        link.to.graphId === graph.id && JSON.stringify(link.to.instancePath) === JSON.stringify(at.instancePath)
        && isPortEndpoint(link.to.endpoint) && link.to.endpoint.node === at.nodeId && link.to.endpoint.port === at.inputId) === true
      return fed ? { trace: traceOf({ ...at, endpoint: { node: asNodeId(at.nodeId), tap: asPortId(at.inputId) } }, tapValue) } : undefined
    },
    sourcesOf: (place, tapValue) => {
      noteWork('wiringIndexes')
      const graph = document.graphs[place.graphId]
      const out = new Map<string, Map<string, CompanionSource>>()
      if (graph === undefined) return out
      const { def: effective, topology } = preparedAt(graph, place.instancePath)
      const targets = [...Object.values(effective.links).flatMap((link) => isPortEndpoint(link.to) ? [link.to] : []),
        ...Object.values(effective.nets).flatMap((net) => net.sinks),
        ...(topology?.projectedParentLinks.flatMap((link) => link.to.graphId === graph.id &&
          JSON.stringify(link.to.instancePath) === JSON.stringify(place.instancePath) && isPortEndpoint(link.to.endpoint) ? [link.to.endpoint] : []) ?? [])]
      for (const target of targets) {
        if (effective.nodes[target.node] === undefined) continue
        const source = traceOf({ ...place, endpoint: { node: target.node, tap: target.port } }, tapValue)?.source
        if (source === undefined) continue
        let ports = out.get(target.node)
        if (ports === undefined) out.set(target.node, (ports = new Map()))
        ports.set(target.port, source)
      }
      return out
    },
    nodeOf: ({ graphId, instancePath, nodeId }) => {
      const graph = document.graphs[graphId]
      const found = graph === undefined ? undefined : nodeOf(graph, instancePath, nodeId)
      return found === undefined ? undefined : { graph: found.prepared.def, node: found.node, schema: found.schema }
    },
    graphOf: ({ graphId, instancePath }) => {
      const graph = document.graphs[graphId]
      return graph === undefined ? undefined : preparedAt(graph, instancePath).def
    },
  }
}

type PreparedOccurrenceGraph = ReturnType<typeof occurrenceGraph> & { readonly index: RerouteIndex }

/** Ephemeral values and topology for tracing in one concrete occurrence. */
function occurrenceGraph(document: WorkflowDocument, def: GraphDef, resolveSchema: (type: string) => NodeSchema | undefined,
  instancePath: readonly string[]) {
  const view = occurrenceDynamicView(document, resolveSchema, instancePath)
  const topology = instancePath.length === 0 ? undefined : effectiveOccurrenceTopology(document, resolveSchema, {
    instancePath: instancePath.slice(0, -1).map(asNodeId), node: asNodeId(instancePath.at(-1)!),
  })
  return { topology, def: { ...def,
    nodes: Object.fromEntries(Object.entries(def.nodes).map(([id, node]) => [id, { ...node,
      values: view.values.get(id) ?? node.values,
      ...(view.dynamic.get(id) === undefined ? {} : { dynamic: view.dynamic.get(id)! }),
    }])),
    ...(topology === undefined ? {} : { links: Object.fromEntries(topology.links.map((link, ordinal) => {
      const id = asLinkId(`companion${ordinal}`)
      return [id, { id, from: link.from.endpoint, to: link.to.endpoint }]
    })), nets: {} }),
  } satisfies GraphDef }
}
