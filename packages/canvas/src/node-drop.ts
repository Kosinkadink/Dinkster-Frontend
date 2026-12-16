import {
  boundaryItems,
  documentResolver,
  innerConstructAddress,
  occurrenceEndpointReferencesDefinition,
  planClipboardPaste,
  planOccurrenceLinkCommand,
  serializeSelection,
  type CommandInvocation,
  type Json,
  type JsonObject,
  type SchemaResolver,
  type WorkflowDocument,
} from '@dinkster/core'
import { commandForScene, frameInsertionGrowthCommands, nodeDropDestination } from './interaction.js'
import { frameBoundaryGrowthCommands, sceneNodeTarget, scopedSceneId, type Scene, type SceneLink, type SceneLinkEnd } from './scene.js'

/** Plan on private documents; commit the entire drop as one shared edit. */
export function planNodeDrop(
  scene: Scene,
  document: WorkflowDocument,
  positions: Readonly<Record<string, { readonly x: number; readonly y: number }>>,
  point: { readonly x: number; readonly y: number },
  stage: (invocation: CommandInvocation, document: WorkflowDocument) => { readonly document: WorkflowDocument; readonly scene: Scene } | undefined,
  actor?: string,
  selection: {
    readonly reroutes?: Readonly<Record<string, { readonly x: number; readonly y: number }>>
    readonly groups?: Readonly<Record<string, { readonly x: number; readonly y: number }>>
    readonly boundary?: Readonly<Partial<Record<'inputs' | 'outputs', { readonly x: number; readonly y: number }>>>
    readonly netViews?: readonly JsonObject[]
  } = {},
  resolve?: SchemaResolver,
): { readonly invocation: CommandInvocation; readonly nodeIds: readonly string[];
  readonly rerouteIds: readonly string[]; readonly groupIds: readonly string[] } | undefined {
  const destination = nodeDropDestination(scene, point, Object.keys(positions))
  if (destination === undefined) return
  const carried = (parent: string | undefined): boolean => {
    while (parent !== undefined) {
      if (positions[parent] !== undefined) return true
      parent = scene.nodes.find((item) => item.id === parent)?.source?.frameId
    }
    return false
  }
  const nodes = scene.nodes.filter((node) => {
    if (positions[node.id] === undefined) return false
    return !carried(node.source?.frameId)
  })
  const target = scene.nodes.find((node) => node.id === destination.frameId)?.frame
  const items = [
    ...nodes.map((node) => ({ kind: 'nodes' as const, id: node.id, localId: sceneNodeTarget(scene, node).nodeId,
      graphId: sceneNodeTarget(scene, node).graphId, position: positions[node.id]! })),
    ...scene.reroutes.filter((item) => selection.reroutes?.[item.id] !== undefined && !carried(item.source?.frameId))
      .map((item) => ({ kind: 'reroutes' as const, id: item.id, localId: item.source?.id ?? item.id,
        graphId: item.source?.graphId ?? scene.graphId, position: selection.reroutes![item.id]! })),
    ...scene.groups.filter((item) => selection.groups?.[item.id] !== undefined && !carried(item.source?.frameId))
      .map((item) => ({ kind: 'groups' as const, id: item.id, localId: item.source?.id ?? item.id,
        graphId: item.source?.graphId ?? scene.graphId, position: selection.groups![item.id]! })),
  ]
  const localPosition = (item: typeof items[number]) => ({
    x: item.position.x - (target?.offsetX ?? 0), y: item.position.y - (target?.offsetY ?? 0),
  })
  const movingItems = items.filter((item) => item.graphId !== destination.graphId)
  const moving = nodes.filter((node) => sceneNodeTarget(scene, node).graphId !== destination.graphId)

  const commands: CommandInvocation[] = []
  const batch = (): CommandInvocation => ({ command: 'batch', params: { invocations: commands as unknown as Json[] },
    ...(actor === undefined ? {} : { actor }) })
  let current = { document, scene }
  const append = (invocation: CommandInvocation): boolean => {
    if (invocation.command === 'batch') commands.push(...(invocation.params as unknown as { invocations: CommandInvocation[] }).invocations)
    else commands.push(invocation)
    const next = stage({ ...invocation, ...(actor === undefined ? {} : { actor }) }, current.document)
    if (next === undefined) return false
    current = next
    return true
  }
  const movedIds = new Set(moving.map((node) => node.id))
  const movedReroutes = new Set(movingItems.filter((item) => item.kind === 'reroutes').map((item) => item.id))
  const schemas = resolve === undefined ? undefined : documentResolver(document, resolve)
  const routingLinks = scene.links.flatMap((link): SceneLink[] => {
    if (link.boundaryBinding?.kind !== 'construct') return [link]
    const side = link.from.kind === 'boundary' || link.from.kind === 'port' && link.from.node === link.source?.frameId ? 'from' : 'to'
    const outer = link[side], inner = link[side === 'from' ? 'to' : 'from']
    if (inner.kind !== 'port' || inner.port !== link.boundaryBinding.port) return [link]
    const prefix = outer.kind === 'port' ? outer.port : outer.kind === 'boundary' ? outer.item : undefined
    if (prefix === undefined) return [link]
    const suffixes = new Set(scene.links.flatMap((candidate) => [candidate.from, candidate.to].flatMap((end) => {
      const address = outer.kind === 'port' && end.kind === 'port' && outer.node === end.node ? end.port
        : outer.kind === 'boundary' && end.kind === 'boundary' && outer.side === end.side ? end.item : undefined
      return address?.startsWith(`${prefix}.`) ? [address.slice(prefix.length)] : []
    })))
    const binding = link.boundaryBinding
    const graph = document.graphs[link.source?.graphId ?? scene.graphId]!
    return [...suffixes].flatMap((suffix): SceneLink[] => {
      const port = schemas === undefined ? `${binding.port}${suffix}`
        : innerConstructAddress(graph, binding, prefix, prefix + suffix, (node) => schemas(node.type))
      if (port === undefined || inner.port !== binding.port && inner.port !== port) return []
      return [{ ...link, id: `${link.id}:${suffix}`,
        [side]: outer.kind === 'port' ? { ...outer, port: prefix + suffix } : { ...outer, item: prefix + suffix },
        [side === 'from' ? 'to' : 'from']: { ...inner, port },
      }]
    })
  })
  const traversed = new Map<string, SceneLink>()
  const key = (end: SceneLinkEnd): string => JSON.stringify(end)
  const isFrame = (end: SceneLinkEnd): boolean => end.kind === 'port' &&
    scene.nodes.some((node) => node.id === end.node && node.frame !== undefined)
  const terminals = (end: SceneLinkEnd, direction: 'from' | 'to', visited = new Set<string>()): SceneLinkEnd[] => {
    const id = key(end)
    if (!isFrame(end) || movedIds.has(end.kind === 'port' ? end.node : '')) return [end]
    if (visited.has(id)) return []
    const nextVisited = new Set([...visited, id])
    const continuations = routingLinks.filter((link) => key(direction === 'from' ? link.to : link.from) === id)
    // A deliberately unbound wall remains an endpoint, not a lost connection.
    if (continuations.length === 0) {
      const pin = end.kind === 'port' ? scene.nodes.find((node) => node.id === end.node)?.layout.pins
        .find((pin) => pin.portId === end.port) : undefined
      return pin?.direction === (direction === 'from' ? 'out' : 'in') ? [end] : []
    }
    return continuations.flatMap((link) => {
      traversed.set(link.id, link)
      return terminals(link[direction], direction, nextVisited)
    })
  }
  const connections = new Map<string, { from: SceneLinkEnd; to: SceneLinkEnd; copied: boolean }>()
  for (const link of routingLinks) {
    if (![link.from, link.to].some((end) => end.kind === 'reroute' ? movedReroutes.has(end.reroute)
      : (end.kind === 'port' || end.kind === 'widgetTap') && movedIds.has(end.node))) continue
    for (const from of terminals(link.from, 'from')) for (const to of terminals(link.to, 'to')) {
      connections.set(JSON.stringify([from, to]), { from, to, copied: link.effectiveIdentity?.kind !== 'occurrence' &&
        key(link.from) === key(from) && key(link.to) === key(to) })
    }
  }

  const byGraph = new Map<string, typeof movingItems>()
  for (const item of movingItems) {
    const entries = byGraph.get(item.graphId) ?? []
    if (!entries.some((entry) => entry.kind === item.kind && entry.localId === item.localId)) entries.push(item)
    byGraph.set(item.graphId, entries)
  }
  const replacements = new Map<string, string>()
  const localReplacements = new Map<string, string>()
  const emptiedPins: JsonObject[] = []
  if (selection.boundary !== undefined && !append({ command: 'selection.move', params: {
    graphId: scene.graphId, nodes: {}, boundary: selection.boundary,
  } })) return
  const tagMoves = new Map<string, JsonObject[]>()
  for (const view of selection.netViews ?? []) {
    const stub = scene.netStubs.find((stub) => stub.netId === view.netId && stub.role === view.role &&
      (view.node === undefined || stub.nodeId === view.node) &&
      (stub.role === 'source' || (view.to as JsonObject)?.node === stub.nodeId && (view.to as JsonObject)?.port === stub.portId))
    if (stub === undefined) return
    const node = scene.nodes.find((node) => node.id === stub.nodeId)
    if (node === undefined) return
    const position = positions[node.id]
    const tag = view.position as { x: number; y: number }
    const graphId = sceneNodeTarget(scene, node).graphId
    const entries = tagMoves.get(graphId) ?? []
    // Stage the offset before the owner moves, in its definition's coordinates.
    entries.push({ netId: stub.netId, role: stub.role,
      ...(stub.role === 'sink' ? { to: { node: sceneNodeTarget(scene, node).nodeId, port: stub.portId } } : {}),
      position: { x: tag.x - (node.source?.offsetX ?? 0) - (position === undefined ? 0 : position.x - node.x),
        y: tag.y - (node.source?.offsetY ?? 0) - (position === undefined ? 0 : position.y - node.y) },
    })
    tagMoves.set(graphId, entries)
  }
  for (const [graphId, netViews] of tagMoves) {
    if (!append({ command: 'selection.move', params: { graphId, nodes: {}, netViews } })) return
  }
  for (const topology of Object.values(document.occurrenceTopologies ?? {})) {
    const affected = Object.values(topology.links).filter((link) => [link.from, link.to].some((end) => {
      if (end.kind === 'boundary') return movingItems.some((item) => item.kind === 'nodes' &&
        occurrenceEndpointReferencesDefinition(end, item.graphId, item.localId))
      return movingItems.some((item) => item.graphId === topology.bodyGraph &&
        ('reroute' in end.endpoint ? item.kind === 'reroutes' && end.endpoint.reroute === item.localId
          : item.kind === 'nodes' && 'node' in end.endpoint && end.endpoint.node === item.localId))
    }))
    if (affected.length === 0) continue
    if (resolve === undefined) return
    const planned = planOccurrenceLinkCommand(current.document, resolve, { command: 'occurrence.link.disconnect',
      owner: topology.owner, bodyGraph: topology.bodyGraph,
      links: affected.map((link) => ({ kind: 'occurrence', owner: topology.owner, linkId: link.id })),
    })
    if (planned === undefined || !append(planned.invocation)) return
  }
  for (const [graphId, entries] of byGraph) {
    const ids = entries.filter((item) => item.kind === 'nodes').map((item) => item.localId)
    const rerouteIds = entries.filter((item) => item.kind === 'reroutes').map((item) => item.localId)
    const groupIds = entries.filter((item) => item.kind === 'groups').map((item) => item.localId)
    const serialized = serializeSelection(current.document, graphId, { nodes: ids, reroutes: rerouteIds, groups: groupIds }, '')
    if (serialized === undefined) return
    // A move keeps linked definitions; a clipboard copy would import new ones.
    const { definitions: _definitions, ...records } = serialized
    const place = (kind: 'nodes' | 'reroutes') => serialized[kind].map((item) => ({ ...item,
      ...(kind === 'nodes' ? { data: moving.find((node) => sceneNodeTarget(scene, node).graphId === graphId &&
        sceneNodeTarget(scene, node).nodeId === (item.data as JsonObject).id)?.node as unknown as Json ?? item.data } : {}),
      view: { ...(item.view as JsonObject), position: localPosition(entries.find((entry) => entry.kind === kind &&
        entry.localId === (item.data as JsonObject).id)!) } as Json,
    }))
    const envelope = { ...records, version: 4 as const,
      nets: (serialized.nets ?? []).filter((raw) => ids.includes(((raw as JsonObject).source as JsonObject).node as string)),
      nodes: place('nodes'), reroutes: place('reroutes'), groups: serialized.groups.map((raw) => {
        const group = raw as JsonObject
        const item = entries.find((item) => item.kind === 'groups' && item.localId === group.id)!
        return { ...group, bounds: { ...(group.bounds as JsonObject), ...localPosition(item) } }
      }),
    }
    const anchors = [...envelope.nodes, ...envelope.reroutes].map((item) => (item.view as JsonObject).position as { x: number; y: number })
    // A move reconnects outside wires after transfer; retain their member addresses.
    const paste = planClipboardPaste(current.document, destination.graphId, envelope, {
      x: anchors.length === 0 ? 0 : Math.min(...anchors.map((p) => p.x)),
      y: anchors.length === 0 ? 0 : Math.min(...anchors.map((p) => p.y)),
    }, actor, false, undefined, undefined, true)
    if (paste === undefined || !append(paste.invocation)) return
    for (const kind of ['nodes', 'reroutes', 'groups'] as const) {
      const selected = entries.filter((item) => item.kind === kind)
      const pastedIds = kind === 'nodes' ? paste.nodeIds : kind === 'reroutes' ? paste.rerouteIds : paste.groupIds
      for (let index = 0; index < selected.length; index++) {
        const localId = pastedIds[index]!
        let appearance = localId
        let frame = scene.nodes.find((node) => node.id === destination.frameId)
        while (frame !== undefined) {
          appearance = scopedSceneId(sceneNodeTarget(scene, frame).nodeId,
            kind === 'nodes' ? 'node' : kind === 'reroutes' ? 'reroute' : 'group', appearance)
          const parent = frame.source?.frameId
          frame = scene.nodes.find((node) => node.id === parent)
        }
        for (const original of movingItems.filter((item) => item.graphId === graphId && item.kind === kind &&
          item.localId === selected[index]!.localId)) {
          replacements.set(original.id, appearance)
          localReplacements.set(original.id, localId)
        }
      }
    }
    for (const side of ['inputs', 'outputs'] as const) {
      for (const item of boundaryItems(document.graphs[graphId]!.boundary, side)) {
        const bindings = [item.binds, ...(item.alsoBinds ?? [])]
        for (const binding of bindings) {
          if (!('node' in binding) || !(ids.includes(binding.node) || binding.viaReroute !== undefined && rerouteIds.includes(binding.viaReroute)) || binding.kind === 'construct') continue
          const frame = scene.nodes.find((node) => node.frame?.graphId === graphId)
          const pin = frame?.layout.pins.find((pin) => pin.direction === (side === 'inputs' ? 'in' : 'out') && pin.portId === item.id)
            ?? (graphId === scene.graphId ? scene.boundaryNodes.find((node) => node.side === side)?.layout.pins
              .find((pin) => pin.portId === item.id) : undefined)
          if (pin === undefined) return
          const unbind = commandForScene(scene, { command: 'boundary.unbind', params: {
            graphId, side, itemId: item.id, ...binding, keepItem: true, retainType: pin.type as unknown as Json,
            ...(pin.label === undefined ? {} : { retainName: pin.label }),
          } }, document)
          if (!append(unbind)) return
        }
        if (bindings.every((binding) => 'node' in binding && (ids.includes(binding.node) || binding.viaReroute !== undefined && rerouteIds.includes(binding.viaReroute))))
          emptiedPins.push({ graphId, side, itemId: item.id })
      }
    }
    if (!append({ command: 'graph.deleteItems', params: { graphId, nodeIds: ids, rerouteIds } })) return
    for (const groupId of groupIds) if (!append({ command: 'view.removeGroup', params: { graphId, groupId } })) return
  }
  const detached = new Set<string>()
  let detachedAncestor: boolean
  do {
    detachedAncestor = false
    for (const link of traversed.values()) {
      const binding = link.boundaryBinding
      if (!link.boundary || binding?.kind !== 'port' || binding.viaReroute !== undefined) continue
      const graphId = link.source?.graphId ?? scene.graphId
      const graph = current.document.graphs[graphId]!
      const child = graph.nodes[binding.node]
      if (child === undefined || !emptiedPins.some((pin) => child.type === `#${String(pin.graphId)}` && pin.itemId === binding.port)) continue
      const boundary = link.from.kind === 'boundary' ? link.from : link.to.kind === 'boundary' ? link.to : undefined
      const end = link.from.kind === 'port' && link.from.node === link.source?.frameId ? link.from : link.to
      if (boundary === undefined && end.kind !== 'port') continue
      const params: JsonObject = { graphId, side: boundary?.side ?? (end === link.from ? 'inputs' : 'outputs'),
        itemId: boundary?.item ?? (end.kind === 'port' ? end.port : ''), ...binding }
      const id = JSON.stringify([graphId, params.side, params.itemId, binding.node, binding.port])
      if (detached.has(id)) continue
      const type = link.fromType ?? link.toType
      if (type === undefined) return
      if (!append(commandForScene(scene, { command: 'boundary.unbind',
        params: { ...params, keepItem: true, retainType: type as unknown as Json },
      }, document))) return
      detached.add(id)
      const side = params.side as 'inputs' | 'outputs'
      if (boundaryItems(current.document.graphs[graphId]!.boundary, side).find((item) => item.id === params.itemId)?.binds.kind === 'unbound') {
        emptiedPins.push({ graphId, side, itemId: params.itemId! })
        detachedAncestor = true
      }
    }
  } while (detachedAncestor)
  for (const link of traversed.values()) {
    if (link.boundary) continue
    const emptiedEnd = (end: SceneLinkEnd): boolean => {
      if (end.kind !== 'port') return false
      const frame = scene.nodes.find((node) => node.id === end.node)?.frame
      return frame !== undefined && emptiedPins.some((pin) => pin.graphId === frame.graphId &&
        (pin.itemId === end.port || end.port.startsWith(`${String(pin.itemId)}.`)))
    }
    const emptied = emptiedEnd(link.from) || emptiedEnd(link.to)
    const graphId = link.source?.graphId ?? scene.graphId
    if (link.netId !== undefined) {
      const net = current.document.graphs[graphId]?.nets[link.netId]
      if (net === undefined) continue
      if (emptiedEnd(link.from)) {
        if (!append({ command: 'net.remove', params: { graphId, netId: net.id } })) return
      } else if (emptiedEnd(link.to) && link.to.kind === 'port') {
        const nodeId = link.to.node
        const toNode = scene.nodes.find((node) => node.id === nodeId)!
        const to = { node: sceneNodeTarget(scene, toNode).nodeId, port: link.to.port }
        if (net.sinks.some((sink) => sink.node === to.node && sink.port === to.port) &&
          !append({ command: 'net.disconnectInput', params: { graphId, to } })) return
      }
      continue
    }
    const linkId = link.source?.id ?? link.id
    if (emptied && current.document.graphs[graphId]?.links[linkId] !== undefined &&
      !append({ command: 'link.disconnect', params: { graphId, linkId } })) return
  }
  const endpoint = (end: SceneLinkEnd): JsonObject => end.kind === 'port' ? { node: replacements.get(end.node) ?? end.node, port: end.port }
    : end.kind === 'widgetTap' ? { node: replacements.get(end.node) ?? end.node, tap: end.input }
      : end.kind === 'reroute' ? { reroute: replacements.get(end.reroute) ?? end.reroute } : { boundary: end.side, item: end.item }
  const localEnd = (end: SceneLinkEnd) => {
    if (end.kind === 'boundary') return undefined
    const id = end.kind === 'reroute' ? end.reroute : end.node
    const node = end.kind === 'reroute' ? undefined : scene.nodes.find((node) => node.id === id)
    const reroute = end.kind === 'reroute' ? scene.reroutes.find((item) => item.id === id) : undefined
    const source = node?.source ?? reroute?.source
    const replacement = localReplacements.get(id)
    const drawn = node === undefined ? undefined : sceneNodeTarget(scene, node)
    const localId = replacement ?? drawn?.nodeId ?? reroute?.source?.id ?? id
    return {
      graphId: replacement === undefined ? drawn?.graphId ?? reroute?.source?.graphId ?? scene.graphId : destination.graphId,
      frameId: replacement === undefined ? source?.frameId : destination.frameId,
      endpoint: end.kind === 'reroute' ? { reroute: localId } : end.kind === 'widgetTap'
        ? { node: localId, tap: end.input } : { node: localId, port: end.port },
    }
  }
  const changedFrames = new Set<string>()
  // Each wire needs current types, but frame geometry belongs to the complete drop.
  const deferGrowth: typeof frameBoundaryGrowthCommands = (_scene, _document, frames) => {
    for (const id of frames) changedFrames.add(id)
    return []
  }
  for (const connection of connections.values()) {
    const from = endpoint(connection.from)
    const to = endpoint(connection.to)
    // Internal copied wires already retain their authored records and nets.
    const movedItem = (end: SceneLinkEnd) => movingItems.find((item) => item.id ===
      (end.kind === 'reroute' ? end.reroute : 'node' in end ? end.node : undefined))
    const originalFrom = movedItem(connection.from), originalTo = movedItem(connection.to)
    if (connection.copied && originalFrom !== undefined && originalTo !== undefined && originalFrom.graphId === originalTo.graphId) continue
    const localFrom = localEnd(connection.from), localTo = localEnd(connection.to)
    // A retained wire within one occurrence needs no wall routing or layout.
    // Repeat inputs still choose their role from the current source type.
    if (localFrom !== undefined && localTo !== undefined && localFrom.graphId === localTo.graphId &&
        localFrom.frameId === localTo.frameId && (localTo.endpoint.node === undefined ||
          current.document.graphs[localTo.graphId]?.nodes[localTo.endpoint.node]?.region === undefined)) {
      if (!append({ command: 'link.connect', params: {
        graphId: localFrom.graphId, from: localFrom.endpoint, to: localTo.endpoint,
      } })) return
      continue
    }
    const connect = commandForScene(current.scene, { command: 'link.connect', params: {
      graphId: current.scene.graphId, from, to, reuseEmptyPins: true, emptiedPins,
    } }, current.document, undefined, deferGrowth)
    if (!append(connect)) return
  }
  const retained = items.filter((item) => item.graphId === destination.graphId)
  if (retained.length > 0 && !append({ command: 'selection.move', params: {
    graphId: destination.graphId, ...Object.fromEntries(['nodes', 'reroutes', 'groups'].map((kind) => [kind,
      Object.fromEntries(retained.filter((item) => item.kind === kind).map((item) => [item.localId, localPosition(item)])),
    ])),
  } })) return
  const growth = frameBoundaryGrowthCommands(scene, current.document, changedFrames, current.scene)
  if (growth.length > 0 && !append({ command: 'batch', params: { invocations: growth as unknown as Json[] } })) return
  const movingFrames = new Set(scene.nodes.filter((node) => node.frame !== undefined &&
    (positions[node.id] !== undefined || carried(node.source?.frameId))).map((node) => node.id))
  commands.push(...frameInsertionGrowthCommands(scene, current.scene, movingFrames))
  return { invocation: batch(), nodeIds: nodes.map((node) => replacements.get(node.id) ?? node.id),
    rerouteIds: items.filter((item) => item.kind === 'reroutes').map((item) => replacements.get(item.id) ?? item.id),
    groupIds: items.filter((item) => item.kind === 'groups').map((item) => replacements.get(item.id) ?? item.id),
  }
}
