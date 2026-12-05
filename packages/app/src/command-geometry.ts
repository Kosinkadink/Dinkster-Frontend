import { boundaryPositions, buildScene, CanvasRenderer, frameBoundaryGrowthCommands, groupItemGeometry, linkIntersectsBox, type BuildSceneInput, type SceneLinkEnd } from '@dinkster/canvas'
import { coreCommandRegistry, createTransactionBuilder, executeCommand, jsonSameValue, subgraphDefIdOf, type BoundaryPositionResolver, type CommandInvocation, type GroupGeometryResolver, type Json, type JsonObject, type NodeHeightResolver, type WorkflowDocument } from '@dinkster/core'

/** Opening and boundary edits carry their geometry in the person's undo step. */
export function frameEditGeometry(before: WorkflowDocument, after: WorkflowDocument,
  invocation: CommandInvocation, input: (document: WorkflowDocument, graphId: string) => BuildSceneInput): CommandInvocation[] {
  const room: CommandInvocation[] = []
  const requested = new Set<string>()
  const visit = (edit: CommandInvocation): void => {
    const params = edit.params as JsonObject | undefined
    if (edit.command === 'view.setSubgraphFrame' && typeof params?.graphId === 'string' && typeof params.nodeId === 'string' &&
      (before.view.graphs[params.graphId]?.nodes[params.nodeId]?.frame?.open === true) !== params.open)
      requested.add(JSON.stringify([params.graphId, params.nodeId]))
    if (edit.command === 'batch' && Array.isArray(params?.invocations))
      (params.invocations as unknown as CommandInvocation[]).forEach(visit)
  }
  visit(invocation)
  // Inner room-making can enlarge a parent's body too, so measure parents last.
  const graphOrder: string[] = []
  const visited = new Set<string>()
  const orderGraph = (graphId: string): void => {
    if (visited.has(graphId)) return
    visited.add(graphId)
    for (const node of Object.values(after.graphs[graphId]?.nodes ?? {})) {
      const body = subgraphDefIdOf(node.type)
      if (body !== undefined) orderGraph(body)
    }
    graphOrder.push(graphId)
  }
  if (requested.size > 0) Object.keys(after.view.graphs).forEach(orderGraph)
  const commands = coreCommandRegistry()
  const sceneOf = (document: WorkflowDocument, graphId: string) => {
    const sceneInput = input(document, graphId)
    return CanvasRenderer.sceneWithBodyRegions(buildScene(sceneInput), undefined, sceneInput.tokens)
  }
  let working = after
  for (const graphId of graphOrder) {
    const previousScene = sceneOf(before, graphId)
    const frames = sceneOf(working, graphId).nodes.filter((node) => node.frame !== undefined && node.source === undefined)
    for (const candidate of frames) {
      const id = candidate.id
      const old = previousScene.nodes.find((node) => node.id === id)
      if (!requested.has(JSON.stringify([graphId, id])) && old?.frame !== undefined &&
        old.layout.width === candidate.layout.width && old.layout.height === candidate.layout.height) continue
      const stored = working.view.graphs[graphId]?.nodes[id]?.frame
      // Reconcile an ancestor from its original placements when its body grows or shrinks.
      const original = createTransactionBuilder(working)
      for (const [nodeId, displacement] of Object.entries(stored?.neighbours ?? {})) {
        if (!working.graphs[graphId]?.nodes[nodeId]) continue
        const path = ['view', 'graphs', graphId, 'nodes', nodeId, 'position']
        if (displacement.before === undefined) original.remove(path)
        else original.set(path, displacement.before)
      }
      for (const [side, displacement] of Object.entries(stored?.boundaryNeighbours ?? {})) {
        const path = ['view', 'graphs', graphId, 'boundary', side]
        if (displacement.before === undefined) original.remove(path)
        else original.set([...path, 'position'], displacement.before)
      }
      const scene = sceneOf(original.current, graphId)
      const frame = scene.nodes.find((node) => node.id === id && node.source === undefined)
      if (frame?.frame === undefined) continue
      const gap = input(working, graphId).tokens.padX * 2
      const distances = { left: 0, right: 0, top: 0, bottom: 0 }
      const verticalShifts = { left: 0, right: 0, top: 0, bottom: 0 }
      const candidates = [
        ...scene.nodes.filter((node) => node.id !== id && node.source === undefined).map((node) => ({
          ...node, boundary: undefined, headerOffset: (node.frame?.stripHeight ?? 0) + (node.frame?.headerExtra ?? 0),
        })),
        ...scene.boundaryNodes.map((node) => ({ ...node, id: node.side, boundary: node.side, headerOffset: 0 })),
      ]
      const uncovered = candidates.filter((node) => node.x >= frame.x + frame.layout.width ||
        node.x + node.layout.width <= frame.x || node.y >= frame.y + frame.layout.height ||
        node.y + node.layout.height <= frame.y)
      const displaced: { node: typeof candidates[number]; side: keyof typeof distances; extraX: number }[] = []
      const placed = ({ node, side, extraX }: typeof displaced[number], distance = distances[side], shiftY = verticalShifts[side]) => ({
        x: node.x + extraX + (side === 'left' ? -distance : side === 'right' ? distance : 0),
        y: node.y + shiftY + (side === 'top' ? -distance : side === 'bottom' ? distance : 0),
        layout: node.layout,
      })
      const endId = (end: SceneLinkEnd) => end.kind === 'port' || end.kind === 'widgetTap' ? end.node :
        end.kind === 'boundary' ? end.side : undefined
      for (const node of candidates) {
        if (uncovered.includes(node)) continue
        const wallSide = node.boundary ?? (scene.links.some((link) => link.from.kind === 'port' && link.from.node === id &&
          link.to.kind === 'port' && link.to.node === node.id) ? 'outputs' :
          scene.links.some((link) => link.to.kind === 'port' && link.to.node === id &&
            (link.from.kind === 'port' || link.from.kind === 'widgetTap') && link.from.node === node.id) ? 'inputs' : undefined)
        const choices = [
          { side: 'left' as const, distance: node.x + node.layout.width - frame.x + gap },
          { side: 'right' as const, distance: frame.x + frame.layout.width - node.x + gap },
          { side: 'top' as const, distance: node.y + node.layout.height - frame.y + gap },
          { side: 'bottom' as const, distance: frame.y + frame.layout.height - node.y + gap },
        ].filter((choice) => wallSide === undefined || choice.side !== (wallSide === 'outputs' ? 'left' : 'right')).flatMap((choice) => {
          const group = [...displaced.filter((entry) => entry.side === choice.side).map((entry) => entry.node), node]
          // A fixed box can block a wire without blocking its endpoint. Offer shared
          // vertical clearances on the matching wall, preserving the side's arrangement.
          const shifts = node.boundary === undefined && wallSide !== undefined && (choice.side === 'left' || choice.side === 'right')
            ? [verticalShifts[choice.side], ...group.flatMap((member) => uncovered.flatMap((other) => [
              other.y - member.y - member.layout.height - gap, other.y + other.layout.height - member.y + gap,
            ]))] : [verticalShifts[choice.side]]
          return [...new Set(shifts)].map((shiftY) => ({ ...choice, shiftY }))
        }).map((choice) => {
          // Connected neighbours keep their wires outside the wall's contents and header.
          const extraX = wallSide !== undefined && (choice.side === 'top' || choice.side === 'bottom') ? wallSide === 'outputs'
            ? Math.max(0, frame.x + frame.layout.width + gap - node.x)
            : Math.min(0, frame.x - node.layout.width - gap - node.x) : 0
          const group = [...displaced.filter((entry) => entry.side === choice.side), { node, side: choice.side, extraX }]
          const obstacles = [...uncovered, ...displaced.filter((entry) => entry.side !== choice.side).map((entry) => placed(entry))]
          const minimum = Math.max(choice.distance, distances[choice.side])
          let distance = minimum
          const next = placed(group[group.length - 1]!, distance, choice.shiftY)
          if (group.slice(0, -1).some((entry) => {
            const other = placed(entry, distance, choice.shiftY)
            return next.x < other.x + other.layout.width && next.x + node.layout.width > other.x &&
              next.y < other.y + other.layout.height && next.y + node.layout.height > other.y
          })) return { ...choice, distance, extraX, cost: Infinity }
          let clear = false
          // A larger shared shift can meet another obstacle; recheck the whole side.
          while (!clear) {
            clear = true
            for (const entry of group) for (const other of obstacles) {
              const position = placed(entry, distance, choice.shiftY)
              if (position.x >= other.x + other.layout.width || position.x + entry.node.layout.width <= other.x ||
                position.y >= other.y + other.layout.height || position.y + entry.node.layout.height <= other.y) continue
              distance = choice.side === 'left' ? entry.node.x + entry.extraX + entry.node.layout.width - other.x + gap :
                choice.side === 'right' ? other.x + other.layout.width - entry.node.x - entry.extraX + gap :
                choice.side === 'top' ? entry.node.y + entry.node.layout.height - other.y + gap :
                other.y + other.layout.height - entry.node.y + gap
              clear = false
            }
          }
          const placements = [...displaced.filter((entry) => entry.side !== choice.side), ...group].map((entry) => ({
            node: entry.node, position: placed(entry, entry.side === choice.side ? distance : undefined,
              entry.side === choice.side ? choice.shiftY : undefined),
          }))
          const delta = (end: SceneLinkEnd) => {
            const entry = placements.find(({ node }) => node.id === endId(end))
            return entry === undefined ? { x: 0, y: 0 } : { x: entry.position.x - entry.node.x, y: entry.position.y - entry.node.y }
          }
          const boxes = [...uncovered.map((node) => ({ node, position: node })), ...placements]
          const blocked = scene.links.some((link) => {
            if (link.hidden === true) return false
            const from = delta(link.from), to = delta(link.to)
            if (from.x === 0 && from.y === 0 && to.x === 0 && to.y === 0) return false
            return boxes.some(({ node, position }) => node.id !== endId(link.from) && node.id !== endId(link.to) &&
              linkIntersectsBox(link.x1 + from.x, link.y1 + from.y, link.x2 + to.x, link.y2 + to.y, {
                x: position.x, y: position.y, width: node.layout.width, height: node.layout.height,
              }))
          })
          // Joining a side retains its arrangement; compare the new node's own clearance cost.
          return { ...choice, distance, extraX, cost: blocked ? Infinity : Math.hypot(choice.distance + distance - minimum, extraX, choice.shiftY) }
        }).sort((a, b) => a.cost - b.cost)
        const { side, distance, extraX, shiftY } = choices[0]!
        distances[side] = distance
        verticalShifts[side] = shiftY
        displaced.push({ node, side, extraX })
      }
      // As with Repeat, each side keeps its arrangement rather than packing individual nodes.
      const position = (entry: typeof displaced[number]) => {
        const { x, y } = placed(entry)
        return { x, y: y + entry.node.headerOffset }
      }
      const neighbours = Object.fromEntries([
        ...scene.nodes.filter((node) => node.source === undefined && stored?.neighbours?.[node.id] !== undefined)
          .map((node) => [node.id, { x: node.x, y: node.y + (node.frame?.stripHeight ?? 0) + (node.frame?.headerExtra ?? 0) }]),
        ...displaced.filter(({ node }) => node.boundary === undefined).map((entry) => [entry.node.id, position(entry)]),
      ])
      const boundaryNeighbours = Object.fromEntries([
        ...scene.boundaryNodes.filter((node) => stored?.boundaryNeighbours?.[node.side] !== undefined)
          .map((node) => [node.side, { x: node.x, y: node.y }]),
        ...displaced.filter(({ node }) => node.boundary !== undefined).map((entry) => [entry.node.boundary!, position(entry)]),
      ])
      if (Object.keys(neighbours).length === 0 && Object.keys(boundaryNeighbours).length === 0) continue
      const command: CommandInvocation = { command: 'view.setSubgraphFrame', params: { graphId, nodeId: id, open: true, neighbours,
        ...(Object.keys(boundaryNeighbours).length === 0 ? {} : { boundaryNeighbours }) } }
      room.push(command)
      const tx = createTransactionBuilder(working)
      executeCommand(commands.get(command.command)!, working, command.params, tx, { kind: 'initial' })
      working = tx.current
    }
  }
  const editsBoundary = (edit: CommandInvocation): boolean => edit.command.startsWith('boundary.') ||
    edit.command === 'batch' && Array.isArray((edit.params as JsonObject)?.invocations) &&
      ((edit.params as JsonObject).invocations as unknown as CommandInvocation[]).some(editsBoundary)
  if (!editsBoundary(invocation)) return room
  const changed = new Set<string>(Object.values(before.graphs).filter((graph) =>
    !jsonSameValue(graph.boundary as unknown as Json, after.graphs[graph.id]?.boundary as unknown as Json)).map((graph) => graph.id))
  if (changed.size === 0) return room
  const growth = new Map<string, CommandInvocation>()
  for (const [graphId, view] of Object.entries(before.view.graphs)) {
    if (!Object.values(view.nodes).some((node) => node.frame?.open === true)) continue
    const scene = buildScene(input(before, graphId))
    const frames = new Set(scene.nodes.filter((node) => {
      if (node.frame === undefined || !changed.has(node.frame.graphId)) return false
      const sourceGraph = node.source?.graphId ?? graphId
      const sourceId = node.source?.nodeId ?? node.id
      // Crossing gestures already carry their compensating geometry.
      return jsonSameValue(before.view.graphs[sourceGraph]?.nodes[sourceId] as unknown as Json,
        after.view.graphs[sourceGraph]?.nodes[sourceId] as unknown as Json)
    }).map((node) => node.id))
    for (const command of frameBoundaryGrowthCommands(scene, after, frames)) {
      const params = command.params as JsonObject
      growth.set(JSON.stringify([params.graphId, params.nodeId]), command)
    }
  }
  return [...room, ...growth.values()]
}

/** Live and background commands use the same natural and persisted geometry. */
export function commandGeometry(input: (document: WorkflowDocument, graphId: string) => BuildSceneInput): {
  boundaryPositionsFor: BoundaryPositionResolver
  nodeHeightFor: NodeHeightResolver
  groupGeometryFor: GroupGeometryResolver
  boundaryFrameCommands: (document: WorkflowDocument, definition: string) => readonly CommandInvocation[]
} {
  return {
    boundaryPositionsFor: (document, graphId) => boundaryPositions(input(document, graphId)),
    groupGeometryFor: (document, graphId) => groupItemGeometry(buildScene(input(document, graphId))),
    boundaryFrameCommands: (document, definition) => Object.values(document.graphs).flatMap((graph) => {
      const frames = new Set(Object.values(graph.nodes).filter((node) => subgraphDefIdOf(node.type) === definition &&
        document.view.graphs[graph.id]?.nodes[node.id]?.frame?.open === true &&
        document.view.graphs[graph.id]?.nodes[node.id]?.collapsed !== true).map((node) => node.id as string))
      if (frames.size === 0) return []
      const scene = buildScene(input(document, graph.id))
      // Keep the painted origin before shorter wall labels can reduce its fallback.
      return frameBoundaryGrowthCommands(scene, document, frames)
    }),
    nodeHeightFor: (document, graphId, nodeId) => {
      const graph = document.view.graphs[graphId]
      const view = graph?.nodes[nodeId]
      // Measure the expanded body even when the whole node is minimized.
      const expanded = view?.collapsed ? {
        ...document, view: { ...document.view, graphs: { ...document.view.graphs,
          [graphId]: { ...graph!, nodes: { ...graph!.nodes, [nodeId]: { ...view, collapsed: false } } },
        } },
      } : document
      return buildScene(input(expanded, graphId)).nodes.find((node) => node.id === nodeId)?.layout.minHeight
    },
  }
}
