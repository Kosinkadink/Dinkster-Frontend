import { boundaryItems, type GraphDef, type WorkflowDocument } from '../format/document.js'
import { asNodeId, asPortId, isPortEndpoint, isWidgetTapRef, type LinkEndpoint, type LinkId, type NodeId, type OccurrenceRef, type PortRef } from '../ids.js'
import { subgraphDefIdOf } from '../invariants.js'
import { buildRerouteIndex, traceEndpointAll } from '../reroute.js'
import type { SchemaResolver } from '../schema/derive-boundary.js'
import { buildGraphConnectivity, elaborateInterface, elabInputsOf } from '../schema/elaborate.js'
import { canonicalTypeIdOf, cardinalityOf, type OuterSource, type TypeExpr } from '../schema/model.js'
import { typesCompatible } from '../schema/type-relations.js'
import { solveGraphTypes, type SolveOptions, type SolveResult } from '../schema/solve.js'
import { documentNodeResolver } from './compile.js'
import { effectiveOccurrenceTopology, resolveOccurrenceLinkEndpoint, resolveOwner, type EffectiveLink, type EffectiveLinkIdentity, type EffectiveOccurrenceTopology } from './effective-topology.js'
import { occurrenceDynamicView } from './occurrence-view.js'

type ProjectedTypeConstraint = NonNullable<SolveOptions['projectedInputs']>[number] & {
  readonly variableSource: symbol
  readonly identity: EffectiveLinkIdentity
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

export function occurrenceTypeSolver(document: WorkflowDocument, resolve: SchemaResolver) {
  const resolveDocumentNode = documentNodeResolver(document, resolve)
  const types = new Map<EffectiveLinkIdentity, TypeExpr>()
  type ProjectionSolve = {
    readonly graph: GraphDef
    readonly result: SolveResult
    readonly projectedInputs: readonly ProjectedTypeConstraint[]
    readonly variableSources: ReadonlyMap<NodeId, symbol>
  }
  const cache = new Map<string, ProjectionSolve>()
  const constraintsOf = (effective: EffectiveOccurrenceTopology | undefined, targetGraphId: string): readonly ProjectedTypeConstraint[] => {
    const successors = new Map<string, LinkEndpoint[]>()
    for (const wire of effective?.links ?? []) {
      if (!('reroute' in wire.from.endpoint)) continue
      const ends = successors.get(wire.from.endpoint.reroute) ?? []
      ends.push(wire.to.endpoint)
      successors.set(wire.from.endpoint.reroute, ends)
    }
    return (effective?.projectedParentLinks ?? []).flatMap((link) => {
      if (link.to.graphId !== targetGraphId) return []
      const solved = solveProjectionGraph(link.from.graphId, link.from.instancePath)
      if (solved === undefined) return []
      const targets: PortRef[] = []
      const pending = [link.to.endpoint]
      const visited = new Set<string>()
      for (let index = 0; index < pending.length; index++) {
        const end = pending[index]!
        if (isPortEndpoint(end)) targets.push(end)
        else if ('reroute' in end && !visited.has(end.reroute)) {
          visited.add(end.reroute)
          pending.push(...(successors.get(end.reroute) ?? []))
        }
      }
      return traceEndpointAll(solved.graph, link.from.endpoint, buildRerouteIndex(solved.graph)).flatMap((trace) => {
        if (trace.kind !== 'output' && trace.kind !== 'tapValue') return []
        const ref = trace.kind === 'output' ? trace.ref : { node: trace.node, port: trace.input }
        const drivers = trace.kind === 'tapValue'
          ? solved.projectedInputs.filter((constraint) => constraint.to.node === ref.node && constraint.to.port === ref.port)
          : []
        const type = solved.result.portTypeOf(ref.node, trace.kind === 'output' ? 'output' : 'input', ref.port)
        const producers = drivers.length > 0 ? drivers : type === undefined ? [] : [{ type,
          itemCount: solved.result.itemCountOf(ref.node, trace.kind === 'output' ? 'output' : 'input', ref.port),
          variableSource: solved.variableSources.get(ref.node)! }]
        return producers.flatMap((producer) => {
          const projected = projectTypeThroughRegionInputs(document, link, producer.type)
          const itemCount = projected === producer.type ? producer.itemCount
            : cardinalityOf(projected) === 'scalar' ? 1 : undefined
          types.set(link.identity, projected)
          return targets.map((to) => ({
            type: projected,
            ...(itemCount === undefined ? {} : { itemCount }),
            to,
            identity: link.identity,
            label: `projected ${JSON.stringify(link.identity)}`,
            variableSource: producer.variableSource,
          }))
        })
      })
    })
  }
  const boundaryTypesOf = (owner: OccurrenceRef | undefined, effective: EffectiveOccurrenceTopology | undefined): NonNullable<SolveOptions['boundaryTypes']> => {
    const at = owner === undefined ? undefined : resolveOwner(document, owner)
    // A region can change cardinality at a wall. Its item deliveries are
    // projected separately; its outer types are not body port constraints.
    if (at === undefined || at.node.region !== undefined || effective === undefined) return []
    return effective.projectedParentLinks.flatMap(({ from, to }) => {
      if (from.graphId !== at.bodyGraph.id || !isPortEndpoint(from.endpoint) || !isPortEndpoint(to.endpoint) || to.instancePath.length >= at.bodyPath.length) return []
      const consumer = solveProjectionGraph(to.graphId, to.instancePath)
      const type = consumer?.result.portTypeOf(to.endpoint.node, 'input', to.endpoint.port)
      return type === undefined ? [] : [{ ...from.endpoint, side: 'output' as const, type }]
    })
  }
  const outputListCountOf = (graph: GraphDef, path: readonly NodeId[]): NonNullable<SolveOptions['outputListCountOf']> => (nodeId, port) => {
    const node = graph.nodes[nodeId]
    const childId = node && subgraphDefIdOf(node.type)
    const child = childId === undefined ? undefined : document.graphs[childId]
    const item = child?.boundary && boundaryItems(child.boundary, 'outputs').find(item => item.id === port)
    if (!node || node.region || !child || !item) return undefined
    const owner = { instancePath: path, node: nodeId }
    const resolved = resolveOccurrenceLinkEndpoint(document, resolve, owner, {
      kind: 'boundary', occurrence: owner, address: { port: asPortId(item.id) },
      route: [{ graph: child.id, boundaryId: item.id, binding: item.binds }],
    }, 'from').endpoint
    if (resolved === undefined) return undefined
    const producer = solveProjectionGraph(resolved.graphId, resolved.instancePath)
    if (producer === undefined) return undefined
    if (isWidgetTapRef(resolved.endpoint))
      return producer.result.listCountOf(resolved.endpoint.node, 'input', resolved.endpoint.tap)
    const counts = traceEndpointAll(producer.graph, resolved.endpoint, buildRerouteIndex(producer.graph)).map(trace =>
      trace.kind === 'output' ? producer.result.listCountOf(trace.ref.node, 'output', trace.ref.port)
        : trace.kind === 'tapValue' ? producer.result.listCountOf(trace.node, 'input', trace.input) : undefined)
    return counts.length > 0 && counts.every(count => count === counts[0]) ? counts[0] : undefined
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
    let solveGraph: GraphDef = {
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
    const projectedInputs = constraintsOf(effective, graph.id)
    const nodes = { ...solveGraph.nodes }
    for (const node of Object.values(nodes)) {
      const incoming = projectedInputs.filter(({ to }) => to.node === node.id)
      if (incoming.length === 0) continue
      const schema = resolveDocumentNode(sourceGraphId, node)
      if (schema === undefined) continue
      let dynamic = node.dynamic
      const slots = elabInputsOf(elaborateInterface(schema, node, baseConnectivity(node.id), { includeDormant: true }))
      for (const slot of slots) {
        if (slot.origin.kind !== 'slot' || slot.origin.variants === undefined) continue
        const owner = occurrenceView.valueOwners.get(node.id)?.get(slot.origin.construct)
        if (owner !== undefined && document.graphs[owner.graphId]?.nodes[owner.nodeId]?.dynamic?.[owner.valueKey]?.selected !== undefined) continue
        const producers = incoming.filter(({ to }) => to.port === slot.address.port)
        if (producers.length === 0 || producers.some(({ type }) => {
          const id = canonicalTypeIdOf(type)
          return id === undefined || id.includes('*')
        })) continue
        const matches = slot.origin.variants.filter((variant) => producers.every(({ type }) => typesCompatible(type, variant.type)))
        if (matches.length !== 1) continue
        const selected = matches[0]!.key
        dynamic = { ...dynamic, [slot.origin.construct]: { ...dynamic?.[slot.origin.construct], selected } }
      }
      if (dynamic !== undefined && dynamic !== node.dynamic) nodes[node.id] = { ...node, dynamic }
    }
    solveGraph = { ...solveGraph, nodes }
    const projectedInputKeys = new Map<string, Set<string>>()
    const projectedOutputKeys = new Map<string, Set<string>>()
    for (const constraint of projectedInputs) {
      const keys = projectedInputKeys.get(constraint.to.node) ?? new Set<string>()
      keys.add(constraint.to.port)
      projectedInputKeys.set(constraint.to.node, keys)
    }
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
      projectedInputs,
      boundaryTypes: boundaryTypesOf(owner, effective),
      outputListCountOf: outputListCountOf(solveGraph, instancePath),
    })
    const variableSources = new Map(Object.keys(solveGraph.nodes).map((nodeId) => [asNodeId(nodeId), Symbol(nodeId)]))
    const solved = {
      graph: solveGraph,
      result,
      projectedInputs: projectedInputs.map((constraint, index) => ({ ...constraint, type: result.projectedInputTypeOf(index) ?? constraint.type })),
      variableSources,
    }
    cache.set(key, solved)
    return solved
  }
  const incomingCardinalityOf = (graphId: string, instancePath: readonly NodeId[], nodeId: NodeId, port: string, source?: OuterSource): 'list' | 'scalar' | 'unknown' => {
    if (source !== undefined) {
      const parents: NodeId[] = []
      for (let parent = source.parent; parent !== undefined; parent = parent.parent) parents.unshift(parent.node.id)
      return solveProjectionGraph(source.graph.id, [...instancePath, nodeId, ...parents])?.result
        .incomingCardinalityOf(source.node.id, port) ?? 'unknown'
    }
    return solveProjectionGraph(graphId, instancePath)?.result.incomingCardinalityOf(nodeId, port) ?? 'unknown'
  }
  return { constraintsOf, boundaryTypesOf, types, solve: solveProjectionGraph, incomingCardinalityOf }
}

/** Resolve parent producers outward for occurrence-local solving and boundary display. */
export function projectedParentTypes(document: WorkflowDocument, resolve: SchemaResolver, topology: EffectiveOccurrenceTopology, graphId: string, owner?: OccurrenceRef) {
  const solver = occurrenceTypeSolver(document, resolve)
  const path = owner === undefined ? [] : [...owner.instancePath, owner.node]
  return { constraints: solver.constraintsOf(topology, graphId), types: solver.types, boundaryTypes: solver.boundaryTypesOf(owner, topology),
    nodes: solver.solve(graphId, path)?.graph.nodes }
}

/** Solve one occurrence without sharing its incoming constraints with sibling instances. */
export function solveOccurrenceTypes(document: WorkflowDocument, resolve: SchemaResolver, graphId: string, instancePath: readonly NodeId[]): SolveResult | undefined {
  return occurrenceTypeSolver(document, resolve).solve(graphId, instancePath)?.result
}
