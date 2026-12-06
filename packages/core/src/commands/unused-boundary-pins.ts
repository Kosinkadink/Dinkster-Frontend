import { resolveOwner } from '../compile/effective-topology.js'
import { boundaryItems, isDisconnectedBoundaryItem, mapBoundaryItems, type BoundaryBinding, type BoundaryItem, type BoundaryRouteLeg, type BoundarySide, type GraphDef, type Json, type JsonObject, type OccurrenceLinkEndpoint, type WorkflowDocument } from '../format/document.js'
import type { LinkEndpoint } from '../ids.js'
import type { CommandInvocation, TransactionBuilder } from './contract.js'
import { pruneNetDisplayState, removeAuthoredNetViews, removeDefinitionLink, removeDriver, removeNetDeliverySuppressions } from './occurrence-cleanup.js'

const sides = ['inputs', 'outputs'] as const

function hasOutsideWire(doc: WorkflowDocument, defId: string, side: BoundarySide, item: BoundaryItem): boolean {
  const isConstruct = item.binds.kind === 'construct'
  const matchPort = (port: string): boolean => port === item.id || (isConstruct && port.startsWith(`${item.id}.`))
  const touches = (graph: GraphDef, targetSide: BoundarySide, endpoint: LinkEndpoint): boolean =>
    'node' in endpoint && graph.nodes[endpoint.node]?.type === `#${defId}` &&
    ('tap' in endpoint ? targetSide === 'inputs' && matchPort(endpoint.tap) : matchPort(endpoint.port))
  const matchSides: readonly BoundarySide[] = side === 'inputs' && isConstruct ? ['inputs', 'outputs'] : [side]
  for (const graph of Object.values(doc.graphs)) {
    for (const s of matchSides) {
      if (Object.values(graph.links).some((link) => touches(graph, s, s === 'inputs' ? link.to : link.from)) ||
          Object.values(graph.nets).some((net) => s === 'inputs' ? net.sinks.some((sink) => touches(graph, s, sink)) : touches(graph, s, net.source)) ||
          boundaryItems(graph.boundary, s).some((outer) => [outer.binds, ...outer.alsoBinds ?? []].some((b) => b.kind !== 'unbound' && touches(graph, s, b)))) return true
    }
  }
  return Object.values(doc.occurrenceTopologies ?? {}).some((topology) => Object.values(topology.links).some((link) =>
    matchSides.some((s) => {
      const end = s === 'inputs' ? link.to : link.from
      return end.kind === 'body' ? touches(doc.graphs[topology.bodyGraph]!, s, end.endpoint)
        : matchPort(end.address.port) && resolveOwner(doc, end.occurrence)?.bodyGraph.id === defId ||
          end.route.some((leg) => leg.graph === defId && leg.boundaryId === item.id)
    })))
}

function survivingBindings(item: BoundaryItem, bindings: readonly BoundaryBinding[], fallback?: BoundaryBinding): BoundaryItem {
  const { alsoBinds: _also, ...rest } = item
  return { ...rest, binds: bindings[0] ?? (fallback?.kind === 'unbound' ? fallback : { kind: 'unbound', type: { kind: 'wildcard' } }),
    ...(bindings.length > 1 ? { alsoBinds: bindings.slice(1) } : {}) }
}

/** Remove the outside deliveries, including wires in enclosing definitions and occurrence overlays. */
export function disconnectUses(tx: TransactionBuilder, def: GraphDef, removed: Record<BoundarySide, BoundaryItem[]>): void {
  const doc = tx.current
  const matches = (side: BoundarySide, port: string) => removed[side].some((item) => item.id === port ||
    item.binds.kind === 'construct' && port.startsWith(`${item.id}.`)) ||
    side === 'outputs' && removed.inputs.some((item) => item.binds.kind === 'construct' && port.startsWith(`${item.id}.`))
  const touches = (graph: GraphDef, side: BoundarySide, endpoint: LinkEndpoint): boolean =>
    'node' in endpoint && graph.nodes[endpoint.node]?.type === `#${def.id}` &&
    ('tap' in endpoint ? matches('inputs', endpoint.tap) : matches(side, endpoint.port))
  for (const side of sides) for (const { id } of removed[side]) {
    if (doc.view.graphs[def.id]?.boundaryPinHeights?.[side]?.[id] !== undefined)
      tx.remove(['view', 'graphs', def.id, 'boundaryPinHeights', side, id])
  }
  for (const graph of Object.values(doc.graphs)) {
    const uses = Object.values(graph.nodes).filter((node) => node.type === `#${def.id}`)
    if (!uses.length) continue
    for (const node of uses) {
      for (const key of Object.keys(node.dynamic ?? {})) {
        if (matches('inputs', key) || matches('outputs', key))
          tx.remove(['graphs', graph.id, 'nodes', node.id, 'dynamic', key])
      }
      const region = node.region
      if (!region) continue
      const path = ['graphs', graph.id, 'nodes', node.id, 'region']
      const roles = Object.entries(region.outputRoles ?? {}).filter(([id, role]) =>
        !matches('outputs', id) && !(role.kind === 'state' && matches('inputs', role.statePort)))
      if (roles.length !== Object.keys(region.outputRoles ?? {}).length) {
        if (roles.length) tx.set([...path, 'outputRoles'], Object.fromEntries(roles))
        else tx.remove([...path, 'outputRoles'])
      }
      for (const field of ['elementPorts', 'statePorts'] as const) {
        const ports = region[field]
        const kept = ports?.filter((id) => !matches('inputs', id) && (field !== 'statePorts' ||
          roles.some(([, role]) => role.kind === 'state' && role.statePort === id)))
        if (!ports || !kept || ports.length === kept.length) continue
        if (kept.length) tx.set([...path, field], kept)
        else {
          tx.remove([...path, field])
          if (field === 'elementPorts' && region.kind === 'repeat') tx.set([...path, 'countPort'], '$times')
        }
      }
      for (const field of ['untilOutput', 'continueOutput'] as const) {
        if (region[field] !== undefined && matches('outputs', region[field])) tx.remove([...path, field])
      }
    }
    for (const link of Object.values(graph.links)) {
      if (touches(graph, 'outputs', link.from) || touches(graph, 'inputs', link.to)) removeDefinitionLink(graph.id, link.id, tx)
    }
    for (const net of Object.values(graph.nets)) {
      if (touches(graph, 'outputs', net.source)) {
        removeNetDeliverySuppressions(graph.id, net.id, undefined, tx)
        removeAuthoredNetViews(tx, (pos) => pos.graphId === graph.id && pos.netId === net.id)
        pruneNetDisplayState(graph.id, net.id, tx)
        tx.remove(['graphs', graph.id, 'nets', net.id])
      } else for (const sink of net.sinks) {
        if (touches(graph, 'inputs', sink)) removeDriver(tx.current.graphs[graph.id]!, graph.id, sink, tx)
      }
    }
    if (graph.boundary) {
      let changed = false
      const boundary = mapBoundaryItems(graph.boundary, (item, side) => {
        const bindings = [item.binds, ...(item.alsoBinds ?? [])]
        const kept = bindings.filter((b) => b.kind === 'unbound' || !touches(graph, side, b))
        if (kept.length === bindings.length) return item
        changed = true
        const primary = item.binds
        const source = primary.kind !== 'unbound' && 'port' in primary ? removed[side].find((row) => row.id === primary.port) : undefined
        return survivingBindings(item, kept, source?.binds)
      })
      if (changed) tx.set(['graphs', graph.id, 'boundary'], boundary as unknown as Json)
    }
  }
  const lostLeg = (leg: BoundaryRouteLeg) => leg.graph === def.id && sides.some((side) => matches(side, leg.boundaryId)) ||
    leg.binding.kind !== 'unbound' && sides.some((side) => touches(doc.graphs[leg.graph]!, side, leg.binding as LinkEndpoint))
  for (const [key, topology] of Object.entries(tx.current.occurrenceTopologies ?? {})) {
    const uses = (endpoint: OccurrenceLinkEndpoint, side: BoundarySide) => endpoint.kind === 'body'
      ? touches(doc.graphs[topology.bodyGraph]!, side, endpoint.endpoint)
      : endpoint.route.some(lostLeg) || resolveOwner(doc, endpoint.occurrence)?.bodyGraph.id === def.id && matches(side, endpoint.address.port)
    for (const link of Object.values(topology.links)) {
      if (uses(link.from, 'outputs') || uses(link.to, 'inputs')) tx.remove(['occurrenceTopologies', key, 'links', link.id])
    }
    const suppressed = topology.suppressedDeliveries ?? []
    const kept = suppressed.filter((s) => s.kind !== 'projectedLeg' || !s.route.some(lostLeg))
    if (kept.length !== suppressed.length) {
      if (kept.length) tx.set(['occurrenceTopologies', key, 'suppressedDeliveries'], kept as unknown as Json)
      else tx.remove(['occurrenceTopologies', key, 'suppressedDeliveries'])
    }
  }
}

/** Compare completed edits, never the temporarily detached end of a rewire or move. */
export function pruneUnusedBoundaryPins(before: WorkflowDocument, tx: TransactionBuilder, invocation: CommandInvocation): void {
  const retained = new Set<string>()
  const visit = (invocation: CommandInvocation): void => {
    const { command } = invocation
    const params = invocation.params as JsonObject
    if (command === 'batch' && Array.isArray(params.invocations)) {
      for (const child of params.invocations) visit(child as unknown as CommandInvocation)
    } else if (command === 'boundary.unbind' && params.removeItem !== true &&
        (params.keepItem === true || params.keepInput === true || params.retainType !== undefined)) {
      retained.add(JSON.stringify([params.graphId, params.side, params.itemId]))
    }
  }
  visit(invocation)
  let previous = before
  while (previous.graphs !== tx.current.graphs || previous.occurrenceTopologies !== tx.current.occurrenceTopologies) {
    const after = tx.current
    const cleanups: (() => void)[] = []
    const outsideChanged = new Set<string>()
    for (const parent of Object.values(previous.graphs)) {
      const next = after.graphs[parent.id]
      if (next?.links !== parent.links || next.nets !== parent.nets || next.boundary !== parent.boundary)
        for (const node of Object.values(parent.nodes)) if (node.type.startsWith('#')) outsideChanged.add(node.type.slice(1))
    }
    for (const graph of Object.values(after.graphs)) {
      const old = previous.graphs[graph.id]
      const outsideEdit = outsideChanged.has(graph.id) || previous.occurrenceTopologies !== after.occurrenceTopologies
      if (!old || graph.keepUnusedPins || !graph.boundary || !outsideEdit &&
          graph.boundary === old.boundary && graph.nodes === old.nodes && graph.reroutes === old.reroutes && !old.keepUnusedPins) continue
      const prior = (side: BoundarySide) => new Map(boundaryItems(old.boundary, side).map((item) => [item.id, item]))
      const items = { inputs: prior('inputs'), outputs: prior('outputs') }
      const removed: Record<BoundarySide, BoundaryItem[]> = { inputs: [], outputs: [] }
      let changed = false
      const boundary = mapBoundaryItems(graph.boundary, (item, side) => {
        const priorItem = items[side].get(item.id)
        if (retained.has(JSON.stringify([graph.id, side, item.id])) && priorItem &&
            [priorItem.binds, ...priorItem.alsoBinds ?? []].some((binding) =>
              binding.kind !== 'unbound' && graph.nodes[binding.node] !== undefined)) return item
        if (!isDisconnectedBoundaryItem(graph, item)) return item
        const lostInside = priorItem && !isDisconnectedBoundaryItem(old, priorItem)
        if (!old.keepUnusedPins && !lostInside && !(outsideEdit && priorItem && hasOutsideWire(previous, graph.id, side, priorItem) &&
            !hasOutsideWire(after, graph.id, side, item))) return item
        changed = true
        removed[side].push(priorItem ?? item)
        return undefined
      })
      if (changed) tx.set(['graphs', graph.id, 'boundary'], boundary as unknown as Json)
      if (changed) cleanups.push(() => disconnectUses(tx, graph, removed))
    }
    for (const cleanup of cleanups) cleanup()
    previous = after
  }
}
