import {
  boundaryItems,
  planClipboardPaste,
  serializeSelection,
  type CommandInvocation,
  type Json,
  type JsonObject,
  type WorkflowDocument,
} from '@dinkster/core'
import { commandForScene, frameInsertionGrowthCommands, nodeDropDestination } from './interaction.js'
import { type Scene, type SceneLink, type SceneLinkEnd, type SceneNode } from './scene.js'

/** Plan on private documents; commit the entire drop as one shared edit. */
export function planNodeDrop(
  scene: Scene,
  document: WorkflowDocument,
  positions: Readonly<Record<string, { readonly x: number; readonly y: number }>>,
  point: { readonly x: number; readonly y: number },
  stage: (invocation: CommandInvocation) => { readonly document: WorkflowDocument; readonly scene: Scene } | undefined,
  actor?: string,
): { readonly invocation: CommandInvocation; readonly nodeIds: readonly string[] } | undefined {
  const destination = nodeDropDestination(scene, point, Object.keys(positions))
  if (destination === undefined) return
  const nodes = scene.nodes.filter((node) => {
    if (positions[node.id] === undefined) return false
    let parent = node.source?.frameId
    while (parent !== undefined) {
      if (positions[parent] !== undefined) return false
      parent = scene.nodes.find((item) => item.id === parent)?.source?.frameId
    }
    return true
  })
  const target = scene.nodes.find((node) => node.id === destination.frameId)?.frame
  const retainedPositions = Object.fromEntries(nodes.map((node) => [node.id, {
    x: positions[node.id]!.x + (node.source?.offsetX ?? 0) - (target?.offsetX ?? 0),
    y: positions[node.id]!.y + (node.source?.offsetY ?? 0) - (target?.offsetY ?? 0),
  }]))
  const moving = nodes.filter((node) => (node.source?.graphId ?? scene.graphId) !== destination.graphId)
  if (moving.length === 0) return { invocation: commandForScene(scene, {
    command: 'node.move', params: { graphId: scene.graphId, positions: retainedPositions },
  }, document), nodeIds: nodes.map((node) => node.id) }

  const commands: CommandInvocation[] = []
  const batch = (): CommandInvocation => ({ command: 'batch', params: { invocations: commands as unknown as Json[] },
    ...(actor === undefined ? {} : { actor }) })
  let current = { document, scene }
  const append = (invocation: CommandInvocation): boolean => {
    if (invocation.command === 'batch') commands.push(...(invocation.params as unknown as { invocations: CommandInvocation[] }).invocations)
    else commands.push(invocation)
    const next = stage(batch())
    if (next === undefined) return false
    current = next
    return true
  }
  const movedIds = new Set(moving.map((node) => node.id))
  const traversed = new Map<string, SceneLink>()
  const key = (end: SceneLinkEnd): string => JSON.stringify(end)
  const isFrame = (end: SceneLinkEnd): boolean => end.kind === 'port' &&
    scene.nodes.some((node) => node.id === end.node && node.frame !== undefined)
  const terminals = (end: SceneLinkEnd, direction: 'from' | 'to', visited = new Set<string>()): SceneLinkEnd[] => {
    const id = key(end)
    if (!isFrame(end) || movedIds.has(end.kind === 'port' ? end.node : '')) return [end]
    if (visited.has(id)) return []
    const nextVisited = new Set([...visited, id])
    const continuations = scene.links.filter((link) => key(direction === 'from' ? link.to : link.from) === id)
    // A deliberately unbound wall remains an endpoint, not a lost connection.
    return continuations.length === 0 ? [end] : continuations.flatMap((link) => {
      traversed.set(link.id, link)
      return terminals(link[direction], direction, nextVisited)
    })
  }
  const connections = new Map<string, { from: SceneLinkEnd; to: SceneLinkEnd }>()
  for (const link of scene.links) {
    if (![link.from, link.to].some((end) => (end.kind === 'port' || end.kind === 'widgetTap') && movedIds.has(end.node))) continue
    for (const from of terminals(link.from, 'from')) for (const to of terminals(link.to, 'to')) {
      connections.set(JSON.stringify([from, to]), { from, to })
    }
  }

  const byGraph = new Map<string, SceneNode[]>()
  for (const node of moving) {
    const graphId = node.source?.graphId ?? scene.graphId
    const entries = byGraph.get(graphId) ?? []
    if (!entries.some((item) => (item.source?.nodeId ?? item.id) === (node.source?.nodeId ?? node.id))) entries.push(node)
    byGraph.set(graphId, entries)
  }
  const replacements = new Map<string, string>()
  const emptiedPins: JsonObject[] = []
  for (const [graphId, entries] of byGraph) {
    const ids = entries.map((node) => node.source?.nodeId ?? node.id)
    const serialized = serializeSelection(current.document, graphId, { nodes: ids, reroutes: [], groups: [] }, '')
    if (serialized === undefined) return
    // A move keeps linked definitions; a clipboard copy would import new ones.
    const { definitions: _definitions, ...records } = serialized
    const envelope = { ...records, version: 4 as const, nets: serialized.nets ?? [], nodes: serialized.nodes.map((item, index) => {
      const node = entries[index]!
      const position = positions[node.id]!
      return { ...item, view: { ...(item.view as JsonObject), position: {
        x: position.x - (target?.offsetX ?? 0), y: position.y - (target?.offsetY ?? 0),
      } } as Json }
    }) }
    const anchors = envelope.nodes.map((item) => (item.view as JsonObject).position as { x: number; y: number })
    const paste = planClipboardPaste(current.document, destination.graphId, envelope, {
      x: Math.min(...anchors.map((p) => p.x)), y: Math.min(...anchors.map((p) => p.y)),
    }, actor)
    if (paste === undefined || !append(paste.invocation)) return
    for (let index = 0; index < entries.length; index++) {
      const localId = paste.nodeIds[index]!
      const appearance = current.scene.nodes.find((node) =>
        (node.source?.graphId ?? current.scene.graphId) === destination.graphId &&
        (node.source?.nodeId ?? node.id) === localId && node.source?.frameId === destination.frameId)
      if (appearance === undefined) return
      for (const original of moving.filter((node) => (node.source?.graphId ?? scene.graphId) === graphId &&
        (node.source?.nodeId ?? node.id) === ids[index])) replacements.set(original.id, appearance.id)
    }
    for (const side of ['inputs', 'outputs'] as const) {
      for (const item of boundaryItems(document.graphs[graphId]!.boundary, side)) {
        const bindings = [item.binds, ...(item.alsoBinds ?? [])]
        for (const binding of bindings) {
          if (!('node' in binding) || !ids.includes(binding.node) || binding.kind === 'construct') continue
          const frame = scene.nodes.find((node) => node.frame?.graphId === graphId)
          const pin = frame?.layout.pins.find((pin) => pin.direction === (side === 'inputs' ? 'in' : 'out') && pin.portId === item.id)
            ?? (graphId === scene.graphId ? scene.boundaryNodes.find((node) => node.side === side)?.layout.pins
              .find((pin) => pin.portId === item.id) : undefined)
          if (pin === undefined) return
          const unbind = commandForScene(scene, { command: 'boundary.unbind', params: {
            graphId, side, itemId: item.id, ...binding, keepItem: true, retainType: pin.type as unknown as Json,
          } }, document)
          if (!append(unbind)) return
        }
        if (bindings.every((binding) => 'node' in binding && ids.includes(binding.node)))
          emptiedPins.push({ graphId, side, itemId: item.id })
      }
    }
    if (!append({ command: 'graph.deleteItems', params: { graphId, nodeIds: ids } })) return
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
    if (link.boundary || link.netId !== undefined) continue
    const emptied = [link.from, link.to].some((end) => {
      if (end.kind !== 'port') return false
      const frame = scene.nodes.find((node) => node.id === end.node)?.frame
      return frame !== undefined && emptiedPins.some((pin) => pin.graphId === frame.graphId && pin.itemId === end.port)
    })
    const graphId = link.source?.graphId ?? scene.graphId
    const linkId = link.source?.id ?? link.id
    if (emptied && current.document.graphs[graphId]?.links[linkId] !== undefined &&
      !append({ command: 'link.disconnect', params: { graphId, linkId } })) return
  }
  const endpoint = (end: SceneLinkEnd): JsonObject => end.kind === 'port' ? { node: replacements.get(end.node) ?? end.node, port: end.port }
    : end.kind === 'widgetTap' ? { node: replacements.get(end.node) ?? end.node, tap: end.input }
      : end.kind === 'reroute' ? { reroute: end.reroute } : { boundary: end.side, item: end.item }
  for (const connection of connections.values()) {
    const from = endpoint(connection.from)
    const to = endpoint(connection.to)
    // Internal copied wires already retain their authored records and nets.
    if ('node' in from && 'node' in to && replacements.has('node' in connection.from ? connection.from.node : '') &&
      replacements.has('node' in connection.to ? connection.to.node : '') &&
      nodes.find((node) => node.id === ('node' in connection.from ? connection.from.node : ''))?.source?.graphId ===
      nodes.find((node) => node.id === ('node' in connection.to ? connection.to.node : ''))?.source?.graphId) continue
    const connect = commandForScene(current.scene, { command: 'link.connect', params: {
      graphId: current.scene.graphId, from, to, reuseEmptyPins: true, emptiedPins,
    } }, current.document)
    if (!append(connect)) return
  }
  const retained = nodes.filter((node) => !movedIds.has(node.id))
  if (retained.length > 0 && !append(commandForScene(current.scene, { command: 'node.move', params: {
    graphId: scene.graphId, positions: Object.fromEntries(retained.map((node) => [node.id, retainedPositions[node.id]!])),
  } }, current.document))) return
  commands.push(...frameInsertionGrowthCommands(scene, current.scene))
  return { invocation: batch(), nodeIds: nodes.map((node) => replacements.get(node.id) ?? node.id) }
}
