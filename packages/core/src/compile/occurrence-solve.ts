import type { GraphDef, WorkflowDocument } from '../format/document.js'
import { asNodeId, isPortEndpoint, type LinkId, type NodeId } from '../ids.js'
import { subgraphDefIdOf } from '../invariants.js'
import { buildRerouteIndex, traceEndpointAll } from '../reroute.js'
import type { SchemaResolver } from '../schema/derive-boundary.js'
import { buildGraphConnectivity } from '../schema/elaborate.js'
import { cardinalityOf, type TypeExpr } from '../schema/model.js'
import { solveGraphTypes, type SolveOptions, type SolveResult } from '../schema/solve.js'
import { documentNodeResolver } from './compile.js'
import { effectiveOccurrenceTopology, type EffectiveLink, type EffectiveLinkIdentity, type EffectiveOccurrenceTopology } from './effective-topology.js'
import { occurrenceDynamicView } from './occurrence-view.js'

type ProjectedTypeConstraint = NonNullable<SolveOptions['projectedInputs']>[number]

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

function occurrenceTypeSolver(document: WorkflowDocument, resolve: SchemaResolver) {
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
    targetGraphId: string,
  ): readonly ProjectedTypeConstraint[] => (effective?.projectedParentLinks ?? []).flatMap((link) => {
    if (link.to.graphId !== targetGraphId) return []
    const solved = solveProjectionGraph(link.from.graphId, link.from.instancePath)
    if (solved === undefined) return []
    return traceEndpointAll(solved.graph, link.from.endpoint, buildRerouteIndex(solved.graph)).flatMap((trace) => {
      const source = trace.kind === 'output' ? { ...trace.ref, side: 'output' as const }
        : trace.kind === 'tapValue' ? { node: trace.node, port: trace.input, side: 'input' as const } : undefined
      if (source === undefined) return []
      const type = solved.result.portTypeOf(source.node, source.side, source.port)
      if (type === undefined) return []
      const projected = projectTypeThroughRegionInputs(document, link, type)
      const itemCount = projected === type ? solved.result.itemCountOf(source.node, source.side, source.port)
        : cardinalityOf(projected) === 'scalar' ? 1 : undefined
      types.set(link.identity, projected)
      return !isPortEndpoint(link.to.endpoint) ? [] : [{
        type: projected,
        ...(itemCount === undefined ? {} : { itemCount }),
        to: link.to.endpoint,
        label: `projected ${JSON.stringify(link.identity)}`,
        variableSource: solved.variableSources.get(source.node)!,
      }]
    })
  })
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
      resolveNode: (node) => resolveDocumentNode(sourceGraphId, node),
      connectivityOf,
      projectedInputs: constraintsOf(effective, graph.id),
    })
    const variableSources = new Map(Object.keys(solveGraph.nodes).map((nodeId) => [asNodeId(nodeId), Symbol(nodeId)]))
    const solved = { graph: solveGraph, result, variableSources }
    cache.set(key, solved)
    return solved
  }
  return { constraintsOf, types, solve: solveProjectionGraph }
}

/** Resolve parent producers outward for occurrence-local solving and boundary display. */
export function projectedParentTypes(document: WorkflowDocument, resolve: SchemaResolver, topology: EffectiveOccurrenceTopology, graphId: string) {
  const solver = occurrenceTypeSolver(document, resolve)
  return { constraints: solver.constraintsOf(topology, graphId), types: solver.types }
}

/** Solve one occurrence without sharing its incoming constraints with sibling instances. */
export function solveOccurrenceTypes(document: WorkflowDocument, resolve: SchemaResolver, graphId: string, instancePath: readonly NodeId[]): SolveResult | undefined {
  return occurrenceTypeSolver(document, resolve).solve(graphId, instancePath)?.result
}
