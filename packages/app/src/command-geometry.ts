import { boundaryPositions, buildScene, frameBoundaryGrowthCommands, groupItemGeometry, type BuildSceneInput } from '@dinkster/canvas'
import { jsonSameValue, subgraphDefIdOf, type BoundaryPositionResolver, type CommandInvocation, type GroupGeometryResolver, type Json, type JsonObject, type NodeHeightResolver, type WorkflowDocument } from '@dinkster/core'

/** Opening and boundary edits carry their geometry in the person's undo step. */
export function frameEditGeometry(before: WorkflowDocument, after: WorkflowDocument,
  invocation: CommandInvocation, input: (document: WorkflowDocument, graphId: string) => BuildSceneInput): CommandInvocation[] {
  const room: CommandInvocation[] = []
  const requested = new Set<string>()
  const visit = (edit: CommandInvocation): void => {
    const params = edit.params as JsonObject | undefined
    if (edit.command === 'view.setSubgraphFrame' && params?.open === true)
      requested.add(JSON.stringify([params.graphId, params.nodeId]))
    if (edit.command === 'batch' && Array.isArray(params?.invocations))
      (params.invocations as unknown as CommandInvocation[]).forEach(visit)
  }
  visit(invocation)
  for (const [graphId, view] of Object.entries(after.view.graphs)) {
    const opening = Object.keys(view.nodes).filter((id) => requested.has(JSON.stringify([graphId, id])) && view.nodes[id]?.frame?.open === true &&
      before.view.graphs[graphId]?.nodes[id]?.frame?.open !== true)
    if (opening.length === 0) continue
    const scene = buildScene(input(after, graphId))
    for (const id of opening) {
      const frame = scene.nodes.find((node) => node.id === id && node.source === undefined)
      if (frame?.frame === undefined) continue
      const gap = input(after, graphId).tokens.padX * 2
      const uncoveredBoundaries = scene.boundaryNodes.filter((node) => node.x >= frame.x + frame.layout.width ||
        node.x + node.layout.width <= frame.x || node.y >= frame.y + frame.layout.height ||
        node.y + node.layout.height <= frame.y)
      const distances = { left: 0, right: 0, top: 0, bottom: 0 }
      const candidates = [
        ...scene.nodes.filter((node) => node.id !== id && node.source === undefined).map((node) => ({
          ...node, boundary: undefined, headerOffset: (node.frame?.stripHeight ?? 0) + (node.frame?.headerExtra ?? 0),
        })),
        ...scene.boundaryNodes.map((node) => ({ ...node, id: node.side, boundary: node.side, headerOffset: 0 })),
      ]
      const displaced = candidates.flatMap((node) => {
        if (node.x >= frame.x + frame.layout.width ||
          node.x + node.layout.width <= frame.x || node.y >= frame.y + frame.layout.height ||
          node.y + node.layout.height <= frame.y) return []
        const choices = [
          { side: 'left' as const, distance: node.x + node.layout.width - frame.x + gap },
          { side: 'right' as const, distance: frame.x + frame.layout.width - node.x + gap },
          { side: 'top' as const, distance: node.y + node.layout.height - frame.y + gap },
          { side: 'bottom' as const, distance: frame.y + frame.layout.height - node.y + gap },
        ].map((choice) => {
          if (node.boundary === undefined) return { ...choice, extraX: 0 }
          // Above/below boxes keep their wires outside the wall's unrelated pins and header.
          const extraX = choice.side === 'top' || choice.side === 'bottom' ? node.boundary === 'outputs'
            ? Math.max(0, frame.x + frame.layout.width + gap - node.x)
            : Math.min(0, frame.x - node.layout.width - gap - node.x) : 0
          let distance = Math.max(choice.distance, distances[choice.side])
          for (const other of uncoveredBoundaries) {
            const x = node.x + extraX + (choice.side === 'left' ? -distance : choice.side === 'right' ? distance : 0)
            const y = node.y + (choice.side === 'top' ? -distance : choice.side === 'bottom' ? distance : 0)
            if (x >= other.x + other.layout.width || x + node.layout.width <= other.x ||
              y >= other.y + other.layout.height || y + node.layout.height <= other.y) continue
            // An uncovered box stays put; choose the shortest route that also clears it.
            distance = choice.side === 'left' ? node.x + node.layout.width - other.x + gap :
              choice.side === 'right' ? other.x + other.layout.width - node.x + gap :
              choice.side === 'top' ? node.y + node.layout.height - other.y + gap :
              other.y + other.layout.height - node.y + gap
          }
          return { ...choice, distance, extraX }
        }).sort((a, b) => Math.hypot(a.distance, a.extraX) - Math.hypot(b.distance, b.extraX))
        const { side, distance, extraX } = choices[0]!
        distances[side] = Math.max(distances[side], distance)
        return [{ node, side, extraX }]
      })
      // As with Repeat, each side keeps its arrangement rather than packing individual nodes.
      const position = ({ node, side, extraX }: typeof displaced[number]) => ({
        x: node.x + extraX + (side === 'left' ? -distances.left : side === 'right' ? distances.right : 0),
        y: node.y + node.headerOffset +
          (side === 'top' ? -distances.top : side === 'bottom' ? distances.bottom : 0),
      })
      const neighbours = Object.fromEntries(displaced.filter(({ node }) => node.boundary === undefined).map((entry) => [entry.node.id, position(entry)]))
      const boundaryNeighbours = Object.fromEntries(displaced.filter(({ node }) => node.boundary !== undefined).map((entry) => [entry.node.boundary!, position(entry)]))
      if (displaced.length > 0) room.push({ command: 'view.setSubgraphFrame', params: { graphId, nodeId: id, open: true, neighbours,
        ...(Object.keys(boundaryNeighbours).length === 0 ? {} : { boundaryNeighbours }) } })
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
