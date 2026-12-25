import {
  documentResolver,
  documentNodeResolver,
  elabOutputsOf,
  expandLifecycleSelectionFromGroups,
  hasSemanticLifecycleSelection,
  lifecycleCanonicalHash,
  lifecycleFlattenFingerprint,
  lifecycleSelectionFingerprint,
  planFlattenOccurrenceTopology,
  planFlattenBoundaryRoutes,
  resolveWidgetTap,
  buildGraphConnectivity,
  elabInputsOf,
  elaborateInterface,
  subgraphDefIdOf,
  type CommandInvocation,
  type CommandOutcome,
  type Json,
  type LifecycleSelectionInput,
  type NodeSchema,
  type ResolvedGeometryItem,
  type WorkflowDocument,
  type GroupMembership,
  coreCommandRegistry,
  createTransactionBuilder,
  executeCommand,
  asPortId,
  isPortEndpoint,
  type JsonObject,
  type PortRef,
  type SchemaResolver,
  type RepeatPair,
} from '@dinkster/core'
import { canvasPaintTokens, defaultTokens, REROUTE_RADIUS, type Scene, type SceneNode } from '@dinkster/canvas'

/** Initial imports and recovered imports arrange the same frames and helpers. */
export function importedRepeatGeometry(sceneOf: (document: WorkflowDocument, graphId: string) => Scene) {
  const helpers: { bodyId: string; nodes: string[]; selection: readonly SceneNode[] }[] = []
  return {
    layout(before: WorkflowDocument, after: WorkflowDocument, graphId: string, pair: RepeatPair): WorkflowDocument {
      const original = sceneOf(before, graphId).nodes.filter((node) => node.source === undefined)
      const body = original.filter((node) => pair.nodes.includes(node.id))
      helpers.push({ bodyId: after.graphs[graphId]!.nodes[pair.close]!.type.slice(1),
        selection: body.length > 0 ? body : original.filter((node) => node.id === pair.open),
        nodes: Object.keys(after.graphs[graphId]!.nodes).filter((id) => id !== pair.close && before.graphs[graphId]!.nodes[id] === undefined) })
      return layoutImportedRepeat(before, after, graphId, pair, sceneOf)
    },
    finish(document: WorkflowDocument): WorkflowDocument {
      for (const { bodyId, nodes, selection } of helpers) {
        // An enclosing loop may move this frame, or refuse the entire nested conversion.
        for (const [graphId, graph] of Object.entries(document.graphs)) {
          const frame = Object.values(graph.nodes).find((node) => node.type === `#${bodyId}`)
          if (frame !== undefined) document = layoutImportedRepeatHelpers(document, graphId, frame.id, nodes, sceneOf, selection)
        }
      }
      return document
    },
  }
}

/** Use the real row geometry for imported frames, as for selection Repeat. */
export function layoutImportedRepeat(before: WorkflowDocument, after: WorkflowDocument, graphId: string, pair: RepeatPair,
  sceneOf: (document: WorkflowDocument, graphId: string) => Scene): WorkflowDocument {
  const original = sceneOf(before, graphId)
  const bodyId = after.graphs[graphId]!.nodes[pair.close]!.type.slice(1)
  const bodyScene = sceneOf(after, bodyId)
  const selected = original.nodes.filter((node) => pair.nodes.includes(node.id) && node.source === undefined)
  const left = Math.min(...(selected.length > 0 ? selected : original.nodes.filter((node) => node.id === pair.open)).map((node) => node.x))
  const top = Math.min(...(selected.length > 0 ? selected : original.nodes.filter((node) => node.id === pair.open)).map((node) => node.y))
  const gap = defaultTokens.padX * 2
  const helpers = bodyScene.nodes.filter((node) => !pair.nodes.includes(node.id) && node.source === undefined)
  const helperLeft = left - Math.max(0, ...helpers.map((node) => node.layout.width)) - gap
  const origin = { x: helpers.length > 0 ? helperLeft : left, y: top }
  const tx = createTransactionBuilder(after)
  let y = top
  for (const node of bodyScene.nodes.filter((node) => node.source === undefined)) {
    const source = selected.find((item) => item.id === node.id)
    const position = source === undefined ? { x: helperLeft, y } : {
      x: source.x, y: source.y + (source.frame?.stripHeight ?? 0) + (source.frame?.headerExtra ?? 0),
    }
    if (source === undefined) y += node.layout.height + gap
    const view = after.view.graphs[bodyId]?.nodes[node.id] ?? {}
    tx.set(['view', 'graphs', bodyId, 'nodes', node.id], { ...view,
      position: { x: position.x - origin.x, y: position.y - origin.y } } as unknown as Json)
  }
  for (const route of original.reroutes.filter((route) => pair.reroutes.includes(route.id) && route.source === undefined))
    tx.set(['view', 'graphs', bodyId, 'reroutes', route.id, 'position'], { x: route.x - origin.x, y: route.y - origin.y })
  tx.set(['view', 'graphs', graphId, 'nodes', pair.close, 'position'], origin)
  const projected = sceneOf(tx.current, graphId).nodes.find((node) => node.id === pair.close)!
  const frameOrigin = { x: projected.frame!.offsetX - projected.x,
    y: projected.frame!.offsetY - projected.y - (projected.frame!.stripHeight ?? 0) - (projected.frame!.headerExtra ?? 0) }
  tx.set(['view', 'graphs', graphId, 'nodes', pair.close], {
    position: { x: origin.x - frameOrigin.x, y: origin.y - frameOrigin.y },
    frame: { open: true, origin: frameOrigin },
  })
  return layoutImportedRepeatHelpers(tx.current, graphId, pair.close,
    Object.keys(after.graphs[graphId]!.nodes).filter((id) => id !== pair.close && before.graphs[graphId]!.nodes[id] === undefined), sceneOf)
}

/** Ordinary replacements can change the frame bounds after its loop is converted. */
export function layoutImportedRepeatHelpers(document: WorkflowDocument, graphId: string, frameId: string,
  helperIds: readonly string[], sceneOf: (document: WorkflowDocument, graphId: string) => Scene,
  selection: readonly SceneNode[] = []): WorkflowDocument {
  let parentScene = sceneOf(document, graphId)
  const frame = parentScene.nodes.find((node) => node.id === frameId)!
  const selected = selection.map((original) => parentScene.nodes.find((node) =>
    node.source?.frameId === frameId && node.source.nodeId === original.id) ?? original)
  if (selected.length > 0) {
    const geometry: ResolvedGeometryItem[] = selected.map((node) => ({ kind: 'node', id: node.id,
      x: node.x, y: node.y, width: node.layout.width, height: node.layout.height }))
    const room = repeatRoomInvocation(document, { ...parentScene,
      nodes: parentScene.nodes.filter((node) => !helperIds.includes(node.id)) }, frame, geometry, defaultTokens.padX * 2)
    if (room !== undefined) {
      const tx = createTransactionBuilder(document)
      executeCommand(coreCommandRegistry().get(room.command)!, document, room.params!, tx, { kind: 'initial' })
      document = tx.current
      parentScene = sceneOf(document, graphId)
    }
  }
  const outsideHelpers = parentScene.nodes.filter((node) => node.source === undefined && helperIds.includes(node.id))
  const neighbors = parentScene.nodes.filter((node) => node.source === undefined && !outsideHelpers.includes(node))
  const gap = defaultTokens.padX * 2
  const clearance = canvasPaintTokens.scene.boundaryGap
  const suppliers = new Set([frameId])
  const ranks = new Map(outsideHelpers.map((node) => [node.id as string, 0]))
  const links = Object.values(document.graphs[graphId]!.links)
  for (let pass = 0; pass < outsideHelpers.length; pass++)
    for (const link of links) {
      if (!isPortEndpoint(link.from) || !isPortEndpoint(link.to)) continue
      if (ranks.has(link.from.node) && suppliers.has(link.to.node)) suppliers.add(link.from.node)
      if (ranks.has(link.from.node) && ranks.has(link.to.node))
        ranks.set(link.to.node, Math.max(ranks.get(link.to.node)!, ranks.get(link.from.node)! + 1))
    }
  const ordered = [...outsideHelpers].sort((a, b) => ranks.get(a.id)! - ranks.get(b.id)!)
  const left = ordered.filter((node) => suppliers.has(node.id))
  const right = ordered.filter((node) => !suppliers.has(node.id))
  let leftX = frame.x - clearance
  const tx = createTransactionBuilder(document)
  const leftPositions = new Map<string, number>()
  for (const node of [...left].reverse()) {
    leftX -= node.layout.width
    leftPositions.set(node.id, leftX)
    leftX -= clearance
  }
  for (const column of [left, right]) {
    let helperY = frame.y
    if (column === left)
      for (const neighbor of neighbors)
        if (neighbor.x < frame.x && neighbor.x + neighbor.layout.width > leftX)
          helperY = Math.max(helperY, neighbor.y + neighbor.layout.height + gap)
    for (const node of column) {
      const x = column === left ? leftPositions.get(node.id)! : frame.x + frame.layout.width + clearance
      for (const neighbor of [...neighbors].sort((a, b) => a.y - b.y))
        if (x < neighbor.x + neighbor.layout.width + gap && x + node.layout.width + gap > neighbor.x &&
            helperY < neighbor.y + neighbor.layout.height + gap && helperY + node.layout.height + gap > neighbor.y)
          helperY = neighbor.y + neighbor.layout.height + gap
      tx.set(['view', 'graphs', graphId, 'nodes', node.id], {
        ...tx.current.view.graphs[graphId]?.nodes[node.id], position: { x, y: helperY },
      })
      // Result links turn back across the column before entering the next helper.
      helperY += node.layout.height + (column === right ? clearance * 2 : gap)
    }
  }
  return tx.current
}

export interface LifecycleSelectionSnapshot extends LifecycleSelectionInput {
  readonly geometry: readonly ResolvedGeometryItem[]
  readonly groupMembership?: GroupMembership
}

/** Selection Repeat and diagnostic repairs preserve the selected nodes' frame origin. */
export function repeatExtractInvocation(document: WorkflowDocument, graphId: string, invocation: CommandInvocation,
  inputs: readonly PortRef[], resolve: SchemaResolver, sceneOf: (document: WorkflowDocument) => Scene, actor?: string,
  moveNeighbours = false): {
  readonly invocation?: CommandInvocation
  readonly diagnostics: readonly import('@dinkster/core').Diagnostic[]
} {
  const params = invocation.params as JsonObject
  const nodeResolver = documentNodeResolver(document, resolve)
  const selected = (params.selection as JsonObject).nodeIds as string[]
  const terminalOutputs = (graphId: string, id: string): (PortRef & { readonly innerPath?: readonly string[] })[] => {
    const graph = document.graphs[graphId]!
    const node = graph.nodes[id]!
    if (node.mode === 'muted' || node.mode === 'bypassed') return []
    const schema = nodeResolver(graphId, node)
    if (schema === undefined) return []
    const connectivity = buildGraphConnectivity(graph)
    const rows = elabOutputsOf(elaborateInterface(schema, node, connectivity(node.id)))
    const outputs = rows
      .filter((output) => !connectivity(node.id).isOutputConnected(output.address.port))
      .map((output) => ({ node: node.id, port: asPortId(output.address.port) }))
    const childId = subgraphDefIdOf(node.type)
    if (rows.length > 0 || childId === undefined || schema.isOutputNode) return outputs
    return Object.keys(document.graphs[childId]!.nodes).flatMap((inner) => terminalOutputs(childId, inner)
      .map((output) => ({ node: node.id, port: output.port, innerPath: [output.node, ...(output.innerPath ?? [])] })))
  }
  const repeatOutputs = selected.flatMap((id) => terminalOutputs(graphId, id))
  const planned: CommandInvocation = { ...invocation, params: { ...params, repeat: true,
    repeatListInputs: inputs as unknown as Json, repeatOutputs: repeatOutputs as unknown as Json } }
  return openFrameExtraction(document, graphId, planned, resolve, sceneOf, actor, moveNeighbours)
}

export function openFrameExtraction(document: WorkflowDocument, graphId: string, planned: CommandInvocation,
  resolve: SchemaResolver, sceneOf: (document: WorkflowDocument) => Scene, actor?: string,
  moveNeighbours = false): { readonly invocation?: CommandInvocation; readonly diagnostics: readonly import('@dinkster/core').Diagnostic[] } {
  const tx = createTransactionBuilder(document, actor)
  const diagnostics = executeCommand(coreCommandRegistry().get('subgraph.extract')!, document, planned.params!, tx,
    { kind: 'initial', schemaResolverFor: () => resolve })
  if (diagnostics.some((diagnostic) => diagnostic.severity === 'error')) return { diagnostics }
  const nodeId = Object.keys(tx.current.graphs[graphId]!.nodes).find((id) => document.graphs[graphId]!.nodes[id] === undefined)!
  const projected = sceneOf(tx.current)
  const frame = projected.nodes.find((node) => node.id === nodeId)!
  const position = tx.current.view.graphs[graphId]!.nodes[nodeId]!.position!
  const origin = { x: frame.frame!.offsetX - position.x, y: frame.frame!.offsetY - position.y }
  planned = { ...planned, params: { ...planned.params as JsonObject, frameOrigin: origin } }
  const room = moveNeighbours ? repeatRoomInvocation(tx.current, projected, { ...frame, x: frame.x - origin.x, y: frame.y - origin.y },
    (planned.params as JsonObject).resolvedGeometry as unknown as readonly ResolvedGeometryItem[], defaultTokens.padX * 2) : undefined
  return { diagnostics, invocation: room === undefined ? planned : { command: 'batch', params: { invocations: [planned, room] as unknown as Json[] } } }
}

/** Clear a Repeat frame without moving its body or breaking a side's arrangement. */
export function repeatRoomInvocation(
  document: WorkflowDocument,
  scene: Scene,
  frame: SceneNode,
  selected: readonly ResolvedGeometryItem[],
  gap: number,
): CommandInvocation | undefined {
  const box = { left: Math.min(...selected.map((item) => item.x)), top: Math.min(...selected.map((item) => item.y)),
    right: Math.max(...selected.map((item) => item.x + item.width)), bottom: Math.max(...selected.map((item) => item.y + item.height)) }
  const nodes = scene.nodes.filter((node) => node.id !== frame.id && node.source === undefined)
  const reroutes = scene.reroutes.filter((item) => item.source === undefined)
  const groups = scene.groups.filter((item) => Object.hasOwn(document.view.graphs[scene.graphId]?.groups ?? {}, item.id))
  const netViews = scene.netStubs.filter((item) => item.nodeId !== frame.id && Object.hasOwn(document.graphs[scene.graphId]!.nets, item.netId))
  const items = [
    ...nodes.map((node) => ({ kind: 'nodes' as const, id: node.id, x: node.x, y: node.y, width: node.layout.width, height: node.layout.height })),
    ...reroutes.map((item) => ({ ...item, kind: 'reroutes' as const, x: item.x - REROUTE_RADIUS, y: item.y - REROUTE_RADIUS,
      width: REROUTE_RADIUS * 2, height: REROUTE_RADIUS * 2 })),
    ...groups.map((item) => ({ ...item, kind: 'groups' as const })),
    ...scene.boundaryNodes.map((item) => ({ kind: 'boundary' as const, id: item.side, x: item.x, y: item.y,
      width: item.layout.width, height: item.layout.height })),
    ...netViews.map((item) => ({ ...item, kind: 'netViews' as const })),
  ]
  const distances = { left: 0, right: 0, top: 0, bottom: 0 }
  const sides = items.map((item) => {
    const choices: { side: keyof typeof distances; distance: number }[] = []
    if (item.x + item.width <= box.left) choices.push({ side: 'left', distance: Math.max(0, item.x + item.width - frame.x + gap) })
    if (item.x >= box.right) choices.push({ side: 'right', distance: Math.max(0, frame.x + frame.layout.width + gap - item.x) })
    if (item.y + item.height <= box.top) choices.push({ side: 'top', distance: Math.max(0, item.y + item.height - frame.y + gap) })
    if (item.y >= box.bottom) choices.push({ side: 'bottom', distance: Math.max(0, frame.y + frame.layout.height + gap - item.y) })
    for (const choice of choices) distances[choice.side] = Math.max(distances[choice.side], choice.distance)
    return choices.map((choice) => choice.side)
  })
  const params: Record<string, Json> = { graphId: scene.graphId }
  items.forEach((item, index) => {
    const side = sides[index]!
    const dx = side.includes('left') ? -distances.left : side.includes('right') ? distances.right : 0
    const dy = side.includes('top') ? -distances.top : side.includes('bottom') ? distances.bottom : 0
    if (dx === 0 && dy === 0) return
    if (item.kind === 'netViews') {
      const stub = netViews.find((stub) => stub.id === item.id)!
      const entries = (params.netViews ??= []) as Json[]
      entries.push({ netId: stub.netId, role: stub.role, ...(stub.role === 'sink' ? { to: { node: stub.nodeId, port: stub.portId } } : {}),
        position: { x: stub.x + dx, y: stub.y + dy } })
    } else {
      const source = item.kind === 'nodes' ? nodes.find((node) => node.id === item.id) : undefined
      const positions = (params[item.kind] ??= {}) as Record<string, Json>
      positions[item.id] = { x: item.x + dx + (item.kind === 'reroutes' ? REROUTE_RADIUS : 0),
        y: item.y + dy + (item.kind === 'reroutes' ? REROUTE_RADIUS : (source?.frame?.stripHeight ?? 0) + (source?.frame?.headerExtra ?? 0)) }
    }
  })
  return Object.keys(params).length === 1 ? undefined : { command: 'selection.move', params }
}

export type ExtractCommit =
  | { readonly status: 'refused'; readonly selectedNodeIds: readonly string[] }
  | { readonly status: 'committed'; readonly selectedNodeIds: readonly string[]; readonly outcome: Extract<CommandOutcome, { ok: true }> }

/** Commit one already validated extraction plan with its default name. */
export async function commitExtract(args: {
  readonly invocation: CommandInvocation
  readonly beforeNodeIds: ReadonlySet<string>
  readonly graphId: string
  readonly dispatch: (invocation: CommandInvocation) => CommandOutcome | Promise<CommandOutcome>
}): Promise<ExtractCommit> {
  const outcome = await args.dispatch(args.invocation)
  if (!outcome.ok) return { status: 'refused', selectedNodeIds: [] }
  return {
    status: 'committed',
    selectedNodeIds: Object.keys(outcome.doc.graphs[args.graphId]?.nodes ?? {}).filter((id) => !args.beforeNodeIds.has(id)),
    outcome,
  }
}

export function extractInvocation(
  doc: WorkflowDocument,
  graphId: string,
  instancePath: readonly string[],
  snapshot: LifecycleSelectionSnapshot,
  name: string | undefined,
  resolveSchema: (type: string) => NodeSchema | undefined,
): CommandInvocation | undefined {
  const groupMembership = doc.view.graphs[graphId]?.groupMembership ?? snapshot.groupMembership
  const expanded = expandLifecycleSelectionFromGroups(snapshot, snapshot.geometry, groupMembership)
  if (expanded === undefined) return undefined
  const selected = new Set([
    ...expanded.selection.nodeIds.map((id) => `node:${id}`),
    ...expanded.selection.rerouteIds.map((id) => `reroute:${id}`),
    ...expanded.selection.groupIds.map((id) => `group:${id}`),
  ])
  const resolvedGeometry = snapshot.geometry.filter((item) => selected.has(`${item.kind}:${item.id}`))
  const selectionFingerprint = lifecycleSelectionFingerprint(doc, graphId, expanded.selection)
  if (selectionFingerprint === undefined) return undefined
  const graph = doc.graphs[graphId]
  if (graph === undefined) return undefined
  const resolve = documentResolver(doc, resolveSchema)
  const connectivity = buildGraphConnectivity(graph)
  const widgetTapSources = Object.values(graph.nodes).flatMap((node) => {
    const schema = resolve(node.type)
    if (schema === undefined) return []
    return elabInputsOf(elaborateInterface(schema, node, connectivity(node.id), { promoteGhosts: false })).flatMap((input) =>
      input.spec.hidden !== true && resolveWidgetTap(schema, node, input.address.port, connectivity(node.id)).ok
        ? [{ node: node.id, tap: input.address.port }]
        : [],
    )
  })
  const minX = Math.min(...resolvedGeometry.map((item) => item.x))
  const minY = Math.min(...resolvedGeometry.map((item) => item.y))
  const maxX = Math.max(...resolvedGeometry.map((item) => item.x + item.width))
  const maxY = Math.max(...resolvedGeometry.map((item) => item.y + item.height))
  const placementCenter = resolvedGeometry.length === 0
    ? { x: 0, y: 0 }
    : { x: (minX + maxX) / 2, y: (minY + maxY) / 2 }
  return {
    command: 'subgraph.extract',
    params: {
      graphId,
      instancePath: [...instancePath],
      selection: expanded.selection,
      selectionFingerprint,
      widgetTapSources,
      groupMemberships: expanded.groups,
      ...(groupMembership !== undefined ? { groupMembership } : {}),
      placementCenter,
      resolvedGeometry,
      ...(name !== undefined && name.trim() !== '' ? { name: name.trim() } : {}),
    } as unknown as Json,
  }
}

export function flattenInvocation(
  doc: WorkflowDocument,
  graphId: string,
  instancePath: readonly string[],
  nodeId: string,
  occurrence: ResolvedGeometryItem,
  bodyGeometry: readonly ResolvedGeometryItem[],
  resolveSchema: (type: string) => NodeSchema | undefined,
  bodyOrigin?: { readonly x: number; readonly y: number },
  intoGroup = false,
): CommandInvocation | undefined {
  const parent = doc.graphs[graphId]
  const node = parent?.nodes[nodeId]
  const bodyId = node === undefined ? undefined : subgraphDefIdOf(node.type)
  const body = bodyId === undefined ? undefined : doc.graphs[bodyId]
  if (parent === undefined || node === undefined || body === undefined) return undefined
  const plan = planFlattenBoundaryRoutes(body, documentResolver(doc, resolveSchema), node, parent)
  const occurrenceOwner = { instancePath: instancePath as never, node: nodeId as never }
  const occurrenceTopology = planFlattenOccurrenceTopology(doc, documentResolver(doc, resolveSchema), occurrenceOwner)
  if (occurrenceTopology.diagnostics.some((diagnostic) => diagnostic.severity === 'error')) return undefined
  const occurrenceTopologyPlanDigest = occurrenceTopology.plan === undefined
    ? undefined
    : lifecycleCanonicalHash(occurrenceTopology.plan)
  const selectionFingerprint = lifecycleFlattenFingerprint(doc, graphId, nodeId, {
    boundaryPlan: plan.boundaryPlan,
    statePlan: plan.statePlan,
    schemaPlanDigest: plan.schemaPlanDigest,
    ...(occurrenceTopology.plan !== undefined ? {
      occurrenceTopologyPlan: occurrenceTopology.plan,
      occurrenceTopologyPlanDigest,
    } : {}),
  })
  if (selectionFingerprint === undefined) return undefined
  return {
    command: 'subgraph.flatten',
    params: {
      ...(intoGroup ? { intoGroup } : {}),
      graphId,
      instancePath: [...instancePath],
      nodeId,
      placementCenter: { x: occurrence.x + occurrence.width / 2, y: occurrence.y + occurrence.height / 2 },
      resolvedGeometry: { occurrence, body: bodyGeometry, ...(bodyOrigin === undefined ? {} : { bodyOrigin }) },
      boundaryPlan: plan.boundaryPlan,
      statePlan: plan.statePlan,
      schemaSnapshot: plan.schemaSnapshot,
      schemaPlanDigest: plan.schemaPlanDigest,
      ...(occurrenceTopology.plan !== undefined ? {
        occurrenceTopologyPlan: occurrenceTopology.plan,
        occurrenceTopologyPlanDigest,
      } : {}),
      selectionFingerprint,
    } as unknown as Json,
  }
}

export function isFlattenSelection(doc: WorkflowDocument, graphId: string, nodeIds: readonly string[], otherCount: number): boolean {
  if (nodeIds.length !== 1 || otherCount !== 0) return false
  const node = doc.graphs[graphId]?.nodes[nodeIds[0]!]
  const bodyId = node === undefined ? undefined : subgraphDefIdOf(node.type)
  return bodyId !== undefined && doc.graphs[bodyId]?.boundary !== undefined
}

export const hasExtractSelection = (snapshot: LifecycleSelectionSnapshot): boolean => {
  const expanded = expandLifecycleSelectionFromGroups(snapshot, snapshot.geometry, snapshot.groupMembership)
  return expanded !== undefined && hasSemanticLifecycleSelection(expanded.selection)
}
