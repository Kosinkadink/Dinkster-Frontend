import { asNodeId, boundaryItems, documentResolver, elabInputsOf, elaborateInterface, occurrenceKey, occurrenceTypeSolver, subgraphDefIdOf, suppressedDeliveryKey, t,
  type LinkEndpoint, type OccurrenceLinkEndpoint, type SchemaResolver, type SuppressedDelivery, type WorkflowDocument } from '@dinkster/core'
import type { AppState, Tab } from './app-state.js'

/** A shared kind edit can leave a wire stored but inactive in another use. */
export function showInactiveKindNotices(app: AppState, tab: Tab, before: WorkflowDocument, after: WorkflowDocument, editedPath: readonly string[], resolve: SchemaResolver): void {
  const changed = new Map<string, Set<string>>()
  for (const graph of Object.values(after.graphs)) {
    const previous = before.graphs[graph.id]
    if (previous === graph || previous === undefined) continue
    for (const node of Object.values(graph.nodes)) {
      const old = previous.nodes[node.id]
      const schema = resolve(node.type)
      if (old === undefined || old.dynamic === node.dynamic || schema === undefined) continue
      for (const input of elabInputsOf(elaborateInterface(schema, node))) {
        if (input.origin.kind !== 'slot' || !input.origin.variants?.length ||
            old.dynamic?.[input.origin.construct]?.selected === node.dynamic?.[input.origin.construct]?.selected) continue
        const nodes = changed.get(graph.id) ?? new Set<string>()
        nodes.add(node.id)
        changed.set(graph.id, nodes)
      }
    }
  }
  if (!changed.size) return
  const oldSolver = occurrenceTypeSolver(before, documentResolver(before, resolve))
  const newSolver = occurrenceTypeSolver(after, documentResolver(after, resolve))
  const places = new Map<string, Set<string>>()
  const visit = (graphId: string, path: readonly string[], ancestors: ReadonlySet<string>): void => {
    if (ancestors.has(graphId)) return
    const graph = after.graphs[graphId]
    if (graph === undefined) return
    if (path.length && changed.has(graphId) && !path.every((id, index) => editedPath[index] === id)) {
      const old = oldSolver.solve(graphId, path.map(asNodeId))
      const current = newSolver.solve(graphId, path.map(asNodeId))
      if (old && current && [...changed.get(graphId)!].some((id) => {
        const schema = resolve(graph.nodes[id]!.type)
        return schema !== undefined && elabInputsOf(elaborateInterface(schema, graph.nodes[id]!)).some((input) =>
          current.result.inputIsInactive(asNodeId(id), input.address.port) && !old.result.inputIsInactive(asNodeId(id), input.address.port))
      })) {
        const uses = places.get(graphId) ?? new Set<string>()
        uses.add(JSON.stringify(path))
        places.set(graphId, uses)
      }
    }
    for (const node of Object.values(graph.nodes)) {
      const child = subgraphDefIdOf(node.type)
      if (child !== undefined) visit(child, [...path, node.id], new Set([...ancestors, graphId]))
    }
  }
  visit(after.root, [], new Set())
  for (const [graphId, uses] of places) {
    const name = after.graphs[graphId]!.name
    const id = app.showTransientStatus(t('boundaryPanel.inactiveInto', { name, count: uses.size }), { tone: 'info' })
    const checkDocument = (doc: WorkflowDocument): void => {
      if ([...changed.get(graphId)!].every((node) =>
        JSON.stringify(doc.graphs[graphId]?.nodes[node]?.dynamic) === JSON.stringify(before.graphs[graphId]?.nodes[node]?.dynamic)))
        app.toastNotifications.update((items) => items.filter((notice) => notice.id !== id))
    }
    let store = tab.store
    let watchDocument = store.document.subscribe(checkDocument)
    // Shared-workspace promotion replaces the session while preserving Undo history.
    const watchTabs = app.tabs.subscribe((tabs) => {
      const current = tabs.find((candidate) => candidate.id === tab.id)
      if (current === undefined) {
        app.toastNotifications.update((items) => items.filter((notice) => notice.id !== id))
      } else if (current.store !== store) {
        watchDocument()
        store = current.store
        watchDocument = store.document.subscribe(checkDocument)
        checkDocument(store.doc)
      }
    })
    const watchToast = app.toastNotifications.subscribe((items) => {
      if (!items.some((notice) => notice.id === id)) { watchDocument(); watchTabs(); watchToast() }
    })
  }
}

/** Count concrete uses that lost outside wires, not definitions, pins, or fan-out branches. */
export function showUnusedPinNotices(app: AppState, tab: Tab, before: WorkflowDocument, after: WorkflowDocument, editedPath: readonly string[]): void {
  if (before.graphs === after.graphs) return
  for (const def of Object.values(after.graphs)) {
    const previous = before.graphs[def.id]
    if (!previous?.boundary || !def.boundary || previous.boundary === def.boundary || def.keepUnusedPins) continue
    for (const side of ['inputs', 'outputs'] as const) {
      const kept = new Set(boundaryItems(def.boundary, side).map((item) => item.id))
      const lost = boundaryItems(previous.boundary, side).filter((item) => !kept.has(item.id))
      if (!lost.length) continue
      const matches = (port: string) => lost.some((item) => port === item.id || item.binds.kind === 'construct' && port.startsWith(`${item.id}.`))
      const places = new Set<string>()
      const visit = (graphId: string, path: readonly string[], ancestors: ReadonlySet<string>): void => {
        if (ancestors.has(graphId)) return
        const graph = before.graphs[graphId]!
        const owner = path.length ? { instancePath: path.slice(0, -1).map(asNodeId), node: asNodeId(path.at(-1)!) } : undefined
        const topology = owner && before.occurrenceTopologies?.[occurrenceKey(owner)]
        const suppressed = new Set(topology?.suppressedDeliveries?.map(suppressedDeliveryKey))
        const note = (endpoint: LinkEndpoint, delivery?: SuppressedDelivery) => {
          if ('node' in endpoint && graph.nodes[endpoint.node]?.type === `#${def.id}` &&
            matches('tap' in endpoint ? endpoint.tap : endpoint.port) && !(delivery && suppressed.has(suppressedDeliveryKey(delivery))))
            places.add(JSON.stringify([...path, endpoint.node]))
        }
        for (const link of Object.values(graph.links)) note(side === 'inputs' ? link.to : link.from, { kind: 'link', linkId: link.id })
        for (const net of Object.values(graph.nets)) for (const sink of net.sinks)
          note(side === 'inputs' ? sink : net.source, { kind: 'netSink', netId: net.id, to: sink })
        for (const item of boundaryItems(graph.boundary, side)) for (const binding of [item.binds, ...item.alsoBinds ?? []])
          if (binding.kind !== 'unbound') note(binding)
        for (const link of Object.values(topology?.links ?? {})) {
          const end: OccurrenceLinkEndpoint = side === 'inputs' ? link.to : link.from
          if (end.kind === 'body') note(end.endpoint)
          else {
            const endpointPath = [...end.occurrence.instancePath, end.occurrence.node]
            let child = before.graphs[before.root]
            for (const hop of endpointPath) child = before.graphs[subgraphDefIdOf(child?.nodes[hop]?.type ?? '') ?? '']
            if (child?.id === def.id && matches(end.address.port)) places.add(JSON.stringify(endpointPath))
          }
        }
        for (const node of Object.values(graph.nodes)) {
          const child = subgraphDefIdOf(node.type)
          if (child && before.graphs[child]) visit(child, [...path, node.id], new Set([...ancestors, graphId]))
        }
      }
      visit(before.root, [], new Set())
      for (let n = 1; n <= editedPath.length; n++) places.delete(JSON.stringify(editedPath.slice(0, n)))
      if (!places.size) continue
      const text = t(side === 'inputs' ? 'boundaryPanel.disconnectedInto' : 'boundaryPanel.disconnectedOutOf', { name: def.name, count: places.size })
      const id = app.showTransientStatus(text, { tone: 'info' })
      const watchDocument = tab.store.document.subscribe((doc) => {
        const current = boundaryItems(doc.graphs[def.id]?.boundary, side)
        if (lost.every((item) => current.some((row) => row.id === item.id)))
          app.toastNotifications.update((items) => items.filter((notice) => notice.id !== id))
      })
      const watchToast = app.toastNotifications.subscribe((items) => {
        if (!items.some((notice) => notice.id === id)) { watchDocument(); watchToast() }
      })
    }
  }
}
