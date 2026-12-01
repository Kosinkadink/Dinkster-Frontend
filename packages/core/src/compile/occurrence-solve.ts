import { boundaryItems, type GraphDef, type WorkflowDocument } from '../format/document.js'
import { asNodeId, asPortId, isPortEndpoint, isRerouteRef, isWidgetTapRef, occurrenceKey, type LinkId, type NodeId } from '../ids.js'
import { subgraphDefIdOf } from '../invariants.js'
import { buildRerouteIndex, rerouteInputTargets, traceEndpointAll, type RerouteTrace } from '../reroute.js'
import type { SchemaResolver } from '../schema/derive-boundary.js'
import { buildGraphConnectivity } from '../schema/elaborate.js'
import { cardinalityOf, inputsOf, type TypeExpr } from '../schema/model.js'
import { effectiveWidgetDefault } from '../schema/widget-defaults.js'
import { combineListCountFacts, solveGraphTypes, type ListCountFact, type SolveOptions, type SolveResult } from '../schema/solve.js'
import { documentNodeResolver } from './compile.js'
import { effectiveOccurrenceTopology, resolveOccurrenceLinkEndpoint, type EffectiveLink, type EffectiveLinkIdentity, type EffectiveOccurrenceTopology } from './effective-topology.js'
import { occurrenceDynamicView } from './occurrence-view.js'

type ProjectedTypeConstraint = NonNullable<SolveOptions['projectedInputs']>[number]

/** Held metadata is owned by a concrete producer, not its shared definition. */
export type OccurrenceListCountEstimate = (instancePath: readonly NodeId[], node: NodeId, port: string) => Extract<ListCountFact, { kind: 'estimate' }> | undefined

export interface OccurrenceSolveOptions extends Pick<SolveOptions, 'fileFacts'> {
  readonly estimateOf?: OccurrenceListCountEstimate
  /** Bound last-run decisions used only when no current count fact is available. */
  readonly fallbackCounts?: ListCountChoices
}

function projectTypeThroughRegionInputs(document: WorkflowDocument, link: EffectiveLink, type: TypeExpr): TypeExpr {
  if (link.identity.kind !== 'parentLeg') return type
  let graph = document.graphs[document.root]
  let routeIndex = 0
  let projected = type
  for (const nodeId of link.to.instancePath) {
    const node = graph?.nodes[nodeId]
    const bodyId = subgraphDefIdOf(node?.type ?? '')
    if (node === undefined || bodyId === undefined) break
    const index = link.identity.route.findIndex((leg, candidate) => candidate >= routeIndex && leg.graph === bodyId)
    if (index >= 0) {
      const leg = link.identity.route[index]!
      if (node.region?.elementPorts?.includes(leg.boundaryId) && projected.kind === 'list') projected = projected.element
      routeIndex = index + 1
    }
    graph = document.graphs[bodyId]
  }
  return projected
}

export function occurrenceTypeSolver(document: WorkflowDocument, resolve: SchemaResolver, options: OccurrenceSolveOptions = {}) {
  const resolveDocumentNode = documentNodeResolver(document, resolve)
  const types = new Map<EffectiveLinkIdentity, TypeExpr>()
  type ProjectionSolve = {
    readonly graph: GraphDef
    readonly result: SolveResult
    readonly variableSources: ReadonlyMap<NodeId, symbol>
  }
  const cache = new Map<string, ProjectionSolve>()
  const constraintsOf = (
    effective: EffectiveOccurrenceTopology | undefined,
    targetGraph: GraphDef,
  ): readonly ProjectedTypeConstraint[] => (effective?.projectedParentLinks ?? []).flatMap((link) => {
    if (link.to.graphId !== targetGraph.id) return []
    const targets = isPortEndpoint(link.to.endpoint) ? [link.to.endpoint]
      : isRerouteRef(link.to.endpoint) ? rerouteInputTargets(targetGraph, link.to.endpoint.reroute) ?? [] : []
    const solved = solveProjectionGraph(link.from.graphId, link.from.instancePath)
    if (solved === undefined) return []
    const upstream = traceEndpointAll(solved.graph, link.from.endpoint, buildRerouteIndex(solved.graph))
    const traces: readonly RerouteTrace[] = isWidgetTapRef(link.from.endpoint) && upstream.some((trace) => trace.kind === 'undriven')
      ? [{ kind: 'tapValue', node: link.from.endpoint.node, input: link.from.endpoint.tap }]
      : upstream
    return traces.flatMap((trace) => {
      const source = trace.kind === 'output' ? { ...trace.ref, side: 'output' as const }
        : trace.kind === 'tapValue' ? { node: trace.node, port: trace.input, side: 'input' as const } : undefined
      if (source === undefined) return []
      const type = solved.result.portTypeOf(source.node, source.side, source.port)
      if (type === undefined) return []
      const projected = projectTypeThroughRegionInputs(document, link, type)
      const itemCount = projected === type ? solved.result.itemCountOf(source.node, source.side, source.port)
        : cardinalityOf(projected) === 'scalar' ? 1 : undefined
      const fact = projected === type ? solved.result.listCountFactOf(source.node, source.side, source.port) : undefined
      const countFiles = projected === type ? solved.result.listCountFilesOf(source.node, source.side, source.port) : []
      const countEstimateRead = projected === type && solved.result.listCountEstimateReadOf(source.node, source.side, source.port)
      types.set(link.identity, projected)
      return targets.map((to) => ({
        type: projected,
        ...(itemCount === undefined ? {} : { itemCount }),
        ...(fact?.kind === 'estimate' ? { itemCountEstimate: fact } : {}),
        countFiles,
        countEstimateRead,
        to,
        label: `projected ${JSON.stringify(link.identity)}`,
        variableSource: solved.variableSources.get(source.node)!,
      }))
    })
  })
  const outputListCountFactOf = (graph: GraphDef, path: readonly NodeId[], nodeId: NodeId, port: string, files?: Set<string>, estimate?: { read: boolean }): ListCountFact | undefined => {
    const node = graph.nodes[nodeId]
    const childId = node && subgraphDefIdOf(node.type)
    const child = childId === undefined ? undefined : document.graphs[childId]
    const item = child?.boundary && boundaryItems(child.boundary, 'outputs').find((item) => item.id === port)
    if (!node || node.region || !child || !item) return undefined
    const owner = { instancePath: path, node: nodeId }
    const resolved = resolveOccurrenceLinkEndpoint(document, resolve, owner, {
      kind: 'boundary', occurrence: owner, address: { port: asPortId(item.id) },
      route: [{ graph: child.id, boundaryId: item.id, binding: item.binds }],
    }, 'from').endpoint
    if (resolved === undefined) return undefined
    const producer = solveProjectionGraph(resolved.graphId, resolved.instancePath)
    if (producer === undefined) return undefined
    if (isWidgetTapRef(resolved.endpoint)) {
      const count = producer.result.listCountFactOf(resolved.endpoint.node, 'input', resolved.endpoint.tap)
      for (const digest of producer.result.listCountFilesOf(resolved.endpoint.node, 'input', resolved.endpoint.tap)) files?.add(digest)
      if (estimate !== undefined) estimate.read ||= producer.result.listCountEstimateReadOf(resolved.endpoint.node, 'input', resolved.endpoint.tap)
      if (count !== undefined) return count
    }
    const counts = traceEndpointAll(producer.graph, resolved.endpoint, buildRerouteIndex(producer.graph)).map((trace) => {
      const source = trace.kind === 'output' ? { ...trace.ref, side: 'output' as const }
        : trace.kind === 'tapValue' ? { node: trace.node, port: trace.input, side: 'input' as const } : undefined
      if (source === undefined) return undefined
      const count = producer.result.listCountFactOf(source.node, source.side, source.port)
      for (const digest of producer.result.listCountFilesOf(source.node, source.side, source.port)) files?.add(digest)
      if (estimate !== undefined) estimate.read ||= producer.result.listCountEstimateReadOf(source.node, source.side, source.port)
      return count
    })
    return combineListCountFacts(counts)
  }
  const outputListCountOf = (graph: GraphDef, path: readonly NodeId[]): NonNullable<SolveOptions['outputListCountOf']> => (node, port) => {
    const fact = outputListCountFactOf(graph, path, node, port)
    return fact?.kind === 'known' ? fact.count : undefined
  }
  const outputListCountEstimateOf = (graph: GraphDef, path: readonly NodeId[]): NonNullable<SolveOptions['outputListCountEstimateOf']> => (node, port) => {
    if (subgraphDefIdOf(graph.nodes[node]?.type ?? '') === undefined) return options.estimateOf?.(path, node, port)
    const fact = outputListCountFactOf(graph, path, node, port)
    return fact?.kind === 'estimate' ? fact : undefined
  }
  const outputListCountFilesOf = (graph: GraphDef, path: readonly NodeId[]): NonNullable<SolveOptions['outputListCountFilesOf']> => (node, port) => {
    const files = new Set<string>()
    outputListCountFactOf(graph, path, node, port, files)
    return [...files]
  }
  const outputListCountEstimateReadOf = (graph: GraphDef, path: readonly NodeId[]): NonNullable<SolveOptions['outputListCountEstimateReadOf']> => (node, port) => {
    const estimate = { read: false }
    outputListCountFactOf(graph, path, node, port, undefined, estimate)
    return estimate.read
  }
  const solveProjectionGraph = (sourceGraphId: string, instancePath: readonly NodeId[]): ProjectionSolve | undefined => {
    const key = JSON.stringify([sourceGraphId, instancePath])
    const cached = cache.get(key)
    if (cached !== undefined) return cached
    const graph = document.graphs[sourceGraphId]
    if (graph === undefined) return undefined
    const owner = instancePath.length === 0 ? undefined : {
      instancePath: instancePath.slice(0, -1),
      node: instancePath[instancePath.length - 1]!,
    }
    const effective = owner === undefined ? undefined : effectiveOccurrenceTopology(document, resolve, owner)
    const occurrenceView = occurrenceDynamicView(document, resolve, instancePath)
    const solveGraph: GraphDef = {
      ...graph,
      nodes: Object.fromEntries(Object.entries(graph.nodes).map(([id, node]) => {
        const dynamic = occurrenceView?.dynamic.get(id)
        const values = occurrenceView?.values.get(id)
        return [id, dynamic === undefined && values === undefined
          ? node
          : { ...node, ...(values !== undefined ? { values } : {}), ...(dynamic !== undefined ? { dynamic } : {}) }]
      })),
      links: effective === undefined ? graph.links : Object.fromEntries(effective.links.map((link, index) => [
        `__projection_solve_${index}`,
        { id: `__projection_solve_${index}` as LinkId, from: link.from.endpoint, to: link.to.endpoint },
      ])) as GraphDef['links'],
      nets: effective === undefined ? graph.nets : {},
    }
    const baseConnectivity = buildGraphConnectivity(solveGraph)
    const projectedInputKeys = new Map<string, Set<string>>()
    const projectedOutputKeys = new Map<string, Set<string>>()
    for (const link of effective?.projectedParentLinks ?? []) {
      if (link.from.graphId === graph.id && isPortEndpoint(link.from.endpoint)) {
        const keys = projectedOutputKeys.get(link.from.endpoint.node) ?? new Set<string>()
        keys.add(link.from.endpoint.port)
        projectedOutputKeys.set(link.from.endpoint.node, keys)
      }
      if (link.to.graphId === graph.id && isPortEndpoint(link.to.endpoint)) {
        const keys = projectedInputKeys.get(link.to.endpoint.node) ?? new Set<string>()
        keys.add(link.to.endpoint.port)
        projectedInputKeys.set(link.to.endpoint.node, keys)
      }
    }
    const connectivityOf = (nodeId: NodeId) => {
      const base = baseConnectivity(nodeId)
      return {
        isInputConnected: (port: string) => projectedInputKeys.get(nodeId)?.has(port) || base.isInputConnected(port),
        isOutputConnected: (port: string) => projectedOutputKeys.get(nodeId)?.has(port) || base.isOutputConnected(port),
        inputPorts: () => [...new Set([...(base.inputPorts?.() ?? []), ...(projectedInputKeys.get(nodeId) ?? [])])],
        outputPorts: () => [...new Set([...(base.outputPorts?.() ?? []), ...(projectedOutputKeys.get(nodeId) ?? [])])],
      }
    }
    const result = solveGraphTypes(solveGraph, resolve, {
      ...(options.fileFacts === undefined ? {} : { fileFacts: options.fileFacts }),
      resolveNode: (node) => resolveDocumentNode(sourceGraphId, node),
      connectivityOf,
      projectedInputs: constraintsOf(effective, solveGraph),
      outputListCountOf: outputListCountOf(solveGraph, instancePath),
      outputListCountEstimateOf: outputListCountEstimateOf(solveGraph, instancePath),
      outputListCountFilesOf: outputListCountFilesOf(solveGraph, instancePath),
      outputListCountEstimateReadOf: outputListCountEstimateReadOf(solveGraph, instancePath),
    })
    const variableSources = new Map(Object.keys(solveGraph.nodes).map((nodeId) => [asNodeId(nodeId), Symbol(nodeId)]))
    const solved = { graph: solveGraph, result, variableSources }
    cache.set(key, solved)
    return solved
  }
  return { constraintsOf, outputListCountOf, outputListCountEstimateOf, outputListCountFilesOf, outputListCountEstimateReadOf, types, solve: solveProjectionGraph }
}

/** Resolve parent producers outward for occurrence-local solving and boundary display. */
export function projectedParentTypes(document: WorkflowDocument, resolve: SchemaResolver, topology: EffectiveOccurrenceTopology | undefined, graph: GraphDef, instancePath: readonly NodeId[] | undefined, options: OccurrenceSolveOptions = {}) {
  const solver = occurrenceTypeSolver(document, resolve, options)
  return {
    constraints: solver.constraintsOf(topology, graph),
    types: solver.types,
    ...(instancePath === undefined ? {} : {
      outputListCountOf: solver.outputListCountOf(graph, instancePath),
      outputListCountEstimateOf: solver.outputListCountEstimateOf(graph, instancePath),
      outputListCountFilesOf: solver.outputListCountFilesOf(graph, instancePath),
      outputListCountEstimateReadOf: solver.outputListCountEstimateReadOf(graph, instancePath),
    }),
  }
}

/** Solve one occurrence without sharing its incoming constraints with sibling instances. */
export function solveOccurrenceTypes(document: WorkflowDocument, resolve: SchemaResolver, graphId: string, instancePath: readonly NodeId[], options: OccurrenceSolveOptions = {}): SolveResult | undefined {
  return occurrenceTypeSolver(document, resolve, options).solve(graphId, instancePath)?.result
}

/** Compile-time count decisions, separate from the workflow's stored counts. */
export type ListCountChoices = Readonly<Record<string, Readonly<Record<string, number>>>>

/** A lower estimate removes active outputs; a higher or unknown estimate cannot add them. */
export function estimatedListCountValues(
  document: WorkflowDocument, resolve: SchemaResolver, graphId: string, instancePath: readonly NodeId[],
  options: OccurrenceSolveOptions = {}, recorded?: ListCountChoices,
): ReadonlyMap<string, Readonly<Record<string, number>>> {
  const result = new Map<string, Readonly<Record<string, number>>>()
  const graph = document.graphs[graphId]
  if (graph === undefined) return result
  const view = occurrenceDynamicView(document, resolve, instancePath, instancePath.length === 0 ? graphId : document.root)
  let solved: SolveResult | undefined
  for (const node of Object.values(graph.nodes)) {
    const schema = resolve(node.type)
    if (schema === undefined) continue
    const fields = inputsOf(schema).filter(field => field.listCountOf !== undefined)
    if (fields.length === 0) continue
    const saved = document.occurrenceListCounts?.[occurrenceKey({ instancePath, node: node.id })]
    const values = saved?.graphId === graphId ? { ...(view.values.get(node.id) ?? node.values), ...saved.counts }
      : view.values.get(node.id) ?? node.values
    const replay = recorded?.[occurrenceKey({ instancePath, node: node.id })]
    const counts: Record<string, number> = {}
    for (const field of fields) {
      const stored = values[field.id] ?? (field.widget && effectiveWidgetDefault(field.widget))
      let count = replay?.[field.id]
      if (recorded === undefined) {
        solved ??= solveOccurrenceTypes(document, resolve, graphId, instancePath, options)
        const fact = solved?.listCountFactOf(node.id, 'input', field.listCountOf!)
        // An unavailable file or disagreeing current estimates are not missing run summaries.
        const canFallback = fact === undefined && !solved?.listCountEstimateReadOf(node.id, 'input', field.listCountOf!) &&
          (solved?.listCountFilesOf(node.id, 'input', field.listCountOf!)?.length ?? 0) === 0
        count = fact?.kind === 'estimate' ? fact.count
          : canFallback ? options.fallbackCounts?.[occurrenceKey({ instancePath, node: node.id })]?.[field.id] : undefined
      }
      if (typeof stored === 'number' && Number.isSafeInteger(stored) && stored >= 0 &&
          count !== undefined && Number.isSafeInteger(count) && count >= 0 && count < stored) counts[field.id] = count
    }
    if (Object.keys(counts).length > 0) result.set(node.id, counts)
  }
  return result
}
