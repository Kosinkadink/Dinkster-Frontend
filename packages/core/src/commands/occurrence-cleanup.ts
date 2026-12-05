import { boundaryItems, withBoundaryItems, type GraphDef, type Json, type OccurrenceLinkEndpoint, type WorkflowDocument } from '../format/document.js'
import { NET_VIEWS_EXT_KEY, removeNetViewPositions, type NetViewPosition } from '../format/net-views.js'
import { isPortEndpoint, isRerouteRef, sameEndpoint, samePortRef, type LinkEndpoint, type PortRef } from '../ids.js'
import { buildRerouteIndex, rerouteInputTargets } from '../reroute.js'
import type { TransactionBuilder } from './contract.js'

/** Run after the whole edit, so a batch can reconnect a wire before its bends are pruned. */
export function pruneDetachedBoundaryReroutes(before: WorkflowDocument, tx: TransactionBuilder): void {
  for (const [graphId, old] of Object.entries(before.graphs)) {
    let graph = tx.current.graphs[graphId]
    const changedLocalLinks = Object.entries(before.occurrenceTopologies ?? {}).flatMap(([key, topology]) =>
      topology.bodyGraph !== graphId ? [] : Object.values(topology.links).filter((link) =>
        tx.current.occurrenceTopologies?.[key]?.links[link.id] !== link))
    if (graph === undefined || graph === old && changedLocalLinks.length === 0 || old.boundary === undefined) continue
    const inputIds = new Set(boundaryItems(graph.boundary, 'inputs').map((item) => item.id))
    const outputs = boundaryItems(graph.boundary, 'outputs')
    if (outputs.some((item) => item.binds.kind === 'unbound' && item.binds.fromInput !== undefined && !inputIds.has(item.binds.fromInput))) {
      tx.set(['graphs', graphId, 'boundary'], withBoundaryItems(graph.boundary, 'outputs', outputs.map((item) => {
        if (item.binds.kind !== 'unbound' || item.binds.fromInput === undefined || inputIds.has(item.binds.fromInput)) return item
        const { fromInput: _input, ...binds } = item.binds
        return { ...item, binds }
      })) as unknown as Json)
      graph = tx.current.graphs[graphId]!
    }
    const items = new Map((['inputs', 'outputs'] as const).flatMap((side) =>
      boundaryItems(graph.boundary, side)).map((item) => [item.id, item]))
    if (changedLocalLinks.length === 0 && !Object.keys(old.links).some((id) => graph.links[id] === undefined) &&
        !Object.keys(old.nodes).some((id) => graph.nodes[id] === undefined) &&
        !Object.keys(old.reroutes).some((id) => graph.reroutes[id] === undefined) &&
        !(['inputs', 'outputs'] as const).some((side) => boundaryItems(old.boundary, side).some((item) => {
          const current = items.get(item.id)
          return current === undefined || (current.alsoBinds?.length ?? 0) < (item.alsoBinds?.length ?? 0) ||
            item.binds.viaReroute !== undefined && current.binds.viaReroute === undefined && current.binds.kind === 'unbound'
        }))) continue
    const candidates = new Set<string>()
    for (const side of ['inputs', 'outputs'] as const) for (const item of boundaryItems(old.boundary, side)) {
      const current = items.get(item.id)
      const retained = current === undefined ? [] : [current.binds, ...(current.alsoBinds ?? [])]
      for (const binding of [item.binds, ...(item.alsoBinds ?? [])]) {
        if (binding.viaReroute !== undefined && !retained.some((next) => next.viaReroute === binding.viaReroute))
          candidates.add(binding.viaReroute)
      }
    }
    for (const link of changedLocalLinks) for (const end of [link.from, link.to]) {
      if (end.kind === 'body' && isRerouteRef(end.endpoint) && old.reroutes[end.endpoint.reroute] !== undefined)
        candidates.add(end.endpoint.reroute)
    }
    for (const link of Object.values(old.links)) if (graph.links[link.id] !== link) {
      if (isRerouteRef(link.from)) candidates.add(link.from.reroute)
      if (isRerouteRef(link.to)) candidates.add(link.to.reroute)
    }
    for (const id of Object.keys(old.reroutes)) if (graph.reroutes[id] === undefined) candidates.add(id)
    if (candidates.size === 0) continue
    const oldIndex = buildRerouteIndex(old)
    const wallComponents = new Set<string>()
    for (const side of ['inputs', 'outputs'] as const) for (const item of boundaryItems(old.boundary, side))
      for (const binding of [item.binds, ...(item.alsoBinds ?? [])])
        if (binding.viaReroute !== undefined) wallComponents.add(binding.viaReroute)
    for (const topology of Object.values(before.occurrenceTopologies ?? {})) if (topology.bodyGraph === graphId)
      for (const link of Object.values(topology.links)) for (const end of [link.from, link.to])
        if (end.kind === 'body' && isRerouteRef(end.endpoint) && old.reroutes[end.endpoint.reroute] !== undefined)
          wallComponents.add(end.endpoint.reroute)
    for (const id of wallComponents) {
      const from = oldIndex.driverOf.get(id)?.from
      if (from !== undefined && isRerouteRef(from)) wallComponents.add(from.reroute)
      for (const link of oldIndex.successorsOf.get(id) ?? []) if (isRerouteRef(link.to)) wallComponents.add(link.to.reroute)
    }
    for (const id of candidates) if (!wallComponents.has(id)) candidates.delete(id)
    for (const id of candidates) {
      const from = oldIndex.driverOf.get(id)?.from
      if (from !== undefined && isRerouteRef(from)) candidates.add(from.reroute)
      for (const link of oldIndex.successorsOf.get(id) ?? []) if (isRerouteRef(link.to)) candidates.add(link.to.reroute)
    }
    const sources = new Set<string>()
    const sinks = new Set<string>()
    for (const side of ['inputs', 'outputs'] as const) for (const item of boundaryItems(graph.boundary, side)) {
      for (const binding of [item.binds, ...(item.alsoBinds ?? [])]) {
        if (binding.viaReroute !== undefined) (side === 'inputs' ? sources : sinks).add(binding.viaReroute)
      }
    }
    const links = Object.values(graph.links)
    for (const link of links) {
      if (!isRerouteRef(link.from) && graph.nodes[link.from.node] !== undefined && isRerouteRef(link.to)) sources.add(link.to.reroute)
      if (!isRerouteRef(link.to) && graph.nodes[link.to.node] !== undefined && isRerouteRef(link.from)) sinks.add(link.from.reroute)
    }
    for (const topology of Object.values(tx.current.occurrenceTopologies ?? {})) {
      if (topology.bodyGraph !== graphId) continue
      for (const link of Object.values(topology.links)) {
        if (link.from.kind === 'body' && isRerouteRef(link.from.endpoint) && graph.reroutes[link.from.endpoint.reroute] !== undefined)
          sinks.add(link.from.endpoint.reroute)
        if (link.to.kind === 'body' && isRerouteRef(link.to.endpoint) && graph.reroutes[link.to.endpoint.reroute] !== undefined)
          sources.add(link.to.endpoint.reroute)
      }
    }
    const index = buildRerouteIndex(graph)
    const expand = (set: Set<string>, forward: boolean): void => {
      for (const id of set) {
        const ends = forward ? (index.successorsOf.get(id) ?? []).map((link) => link.to)
          : [index.driverOf.get(id)?.from]
        for (const end of ends) if (end !== undefined && isRerouteRef(end)) set.add(end.reroute)
      }
    }
    expand(sources, true)
    expand(sinks, false)
    const removed = new Set([...candidates].filter((id) => !sources.has(id) || !sinks.has(id) || graph.reroutes[id] === undefined))
    for (const id of removed) {
      if (graph.reroutes[id] !== undefined) tx.remove(['graphs', graphId, 'reroutes', id])
      if (tx.current.view.graphs[graphId]?.reroutes?.[id] !== undefined) tx.remove(['view', 'graphs', graphId, 'reroutes', id])
    }
    for (const link of links) {
      if (isRerouteRef(link.from) && removed.has(link.from.reroute) || isRerouteRef(link.to) && removed.has(link.to.reroute))
        removeDefinitionLink(graphId, link.id, tx)
    }
    for (const [key, topology] of Object.entries(tx.current.occurrenceTopologies ?? {})) {
      if (topology.bodyGraph !== graphId) continue
      for (const link of Object.values(topology.links)) if ([link.from, link.to].some((end) =>
        end.kind === 'body' && isRerouteRef(end.endpoint) && removed.has(end.endpoint.reroute)))
        tx.remove(['occurrenceTopologies', key, 'links', link.id])
    }
    let boundary = graph.boundary
    let changed = removed.size > 0
    for (const side of ['inputs', 'outputs'] as const) {
      boundary = withBoundaryItems(boundary, side, boundaryItems(boundary, side).flatMap((item) => {
        const bindings = [item.binds, ...(item.alsoBinds ?? [])].filter((binding) => binding.viaReroute === undefined || !removed.has(binding.viaReroute)).map((binding) => {
          if (side !== 'inputs' || binding.kind !== 'port' || binding.viaReroute === undefined || graph.nodes[binding.node] !== undefined) return binding
          const target = rerouteInputTargets(graph, binding.viaReroute)?.find((end) => graph.nodes[end.node] !== undefined)
          if (target === undefined) return binding
          changed = true
          return { ...binding, node: target.node, port: target.port }
        })
        if (bindings.length === 0) return []
        if (bindings.length === 1 + (item.alsoBinds?.length ?? 0) &&
            bindings.every((binding, index) => binding === [item.binds, ...(item.alsoBinds ?? [])][index])) return [item]
        const { alsoBinds: _also, ...single } = item
        return [{ ...single, binds: bindings[0]!, ...(bindings.length > 1 ? { alsoBinds: bindings.slice(1) } : {}) }]
      }))
    }
    if (changed) tx.set(['graphs', graphId, 'boundary'], boundary as unknown as Json)
  }
  for (const [key, topology] of Object.entries(tx.current.occurrenceTopologies ?? {})) {
    if (topology === before.occurrenceTopologies?.[key] || before.occurrenceTopologies?.[key]?.reroutes === undefined) continue
    const local = (end: OccurrenceLinkEndpoint): string | undefined =>
      end.kind === 'body' && isRerouteRef(end.endpoint) && topology.reroutes?.[end.endpoint.reroute] !== undefined
        ? end.endpoint.reroute : undefined
    const links = Object.values(topology.links)
    const sources = new Set<string>()
    const sinks = new Set<string>()
    for (const link of links) {
      const from = local(link.from)
      const to = local(link.to)
      if (from === undefined && to !== undefined) sources.add(to)
      if (to === undefined && from !== undefined) sinks.add(from)
    }
    for (const [reachable, forward] of [[sources, true], [sinks, false]] as const) {
      for (const id of reachable) for (const link of links) {
        if (local(forward ? link.from : link.to) !== id) continue
        const next = local(forward ? link.to : link.from)
        if (next !== undefined) reachable.add(next)
      }
    }
    const removed = new Set(Object.keys(topology.reroutes ?? {}).filter((id) => !sources.has(id) || !sinks.has(id)))
    for (const id of removed) {
      tx.remove(['occurrenceTopologies', key, 'reroutes', id])
      if (tx.current.view.occurrenceReroutes?.[key]?.[id] !== undefined) tx.remove(['view', 'occurrenceReroutes', key, id])
    }
    for (const link of links) if (removed.has(local(link.from) ?? '') || removed.has(local(link.to) ?? ''))
      tx.remove(['occurrenceTopologies', key, 'links', link.id])
  }
}

/** Replace an input's link or net delivery, including its occurrence view state. */
export function removeDriver(def: GraphDef, graphId: string, to: LinkEndpoint, tx: TransactionBuilder): void {
  for (const [linkId, link] of Object.entries(def.links)) {
    if (sameEndpoint(link.to, to)) removeDefinitionLink(graphId, linkId, tx)
  }
  if (!isPortEndpoint(to)) return
  for (const [netId, net] of Object.entries(def.nets)) {
    const kept = net.sinks.filter((s) => !samePortRef(s, to))
    if (kept.length !== net.sinks.length) {
      removeNetDeliverySuppressions(graphId, netId, [to], tx)
      tx.set(['graphs', graphId, 'nets', netId, 'sinks'], kept as unknown as Json)
      removeAuthoredNetViews(tx, (position) =>
        position.graphId === graphId && position.netId === netId &&
        position.role === 'sink' && samePortRef(position.to, to),
      )
    }
  }
}

export function removeAuthoredNetViews(
  tx: TransactionBuilder,
  matches: (position: NetViewPosition) => boolean,
): void {
  const next = removeNetViewPositions(tx.current, matches)
  if (next !== undefined) tx.set(['ext', NET_VIEWS_EXT_KEY], next)
}

/** A removed net must not linger in the graph view's collapsedNets/guideNets. */
export function pruneNetDisplayState(graphId: string, netId: string, tx: TransactionBuilder): void {
  const view = tx.current.view.graphs[graphId]
  const collapsed = view?.collapsedNets
  if (collapsed?.includes(netId)) {
    tx.set(['view', 'graphs', graphId, 'collapsedNets'], collapsed.filter((n) => n !== netId))
  }
  const guides = view?.guideNets
  if (guides?.includes(netId)) {
    tx.set(['view', 'graphs', graphId, 'guideNets'], guides.filter((n) => n !== netId))
  }
}

export function removeNetDeliverySuppressions(
  graphId: string,
  netId: string,
  removedSinks: readonly PortRef[] | undefined,
  tx: TransactionBuilder,
): void {
  for (const [key, topology] of Object.entries(tx.current.occurrenceTopologies ?? {})) {
    const kept = (topology.suppressedDeliveries ?? []).filter((suppression) => {
      if (suppression.kind === 'netSink') {
        return topology.bodyGraph !== graphId || suppression.netId !== netId ||
          (removedSinks !== undefined && !removedSinks.some((sink) => samePortRef(sink, suppression.to)))
      }
      if (suppression.kind !== 'projectedLeg' || suppression.delivery.kind !== 'netSink') return true
      const delivery = suppression.delivery
      return delivery.graph !== graphId || delivery.netId !== netId ||
        (removedSinks !== undefined && !removedSinks.some((sink) => samePortRef(sink, delivery.to)))
    })
    if (kept.length === (topology.suppressedDeliveries?.length ?? 0)) continue
    if (kept.length === 0) tx.remove(['occurrenceTopologies', key, 'suppressedDeliveries'])
    else tx.set(['occurrenceTopologies', key, 'suppressedDeliveries'], kept as unknown as Json)
  }
}

export function removeProjectedLinkSuppressions(graphId: string, linkId: string, tx: TransactionBuilder): void {
  for (const [key, topology] of Object.entries(tx.current.occurrenceTopologies ?? {})) {
    const kept = (topology.suppressedDeliveries ?? []).filter((suppression) =>
      suppression.kind !== 'projectedLeg' || suppression.delivery.kind !== 'link' ||
      suppression.delivery.graph !== graphId || suppression.delivery.linkId !== linkId)
    if (kept.length === (topology.suppressedDeliveries?.length ?? 0)) continue
    if (kept.length === 0) tx.remove(['occurrenceTopologies', key, 'suppressedDeliveries'])
    else tx.set(['occurrenceTopologies', key, 'suppressedDeliveries'], kept as unknown as Json)
  }
}

export function removeDefinitionLink(graphId: string, linkId: string, tx: TransactionBuilder): void {
  removeProjectedLinkSuppressions(graphId, linkId, tx)
  tx.remove(['graphs', graphId, 'links', linkId])
}

export function removeNet(graphId: string, netId: string, tx: TransactionBuilder): void {
  removeNetDeliverySuppressions(graphId, netId, undefined, tx)
  tx.remove(['graphs', graphId, 'nets', netId])
  removeAuthoredNetViews(tx, (position) => position.graphId === graphId && position.netId === netId)
  pruneNetDisplayState(graphId, netId, tx)
}
