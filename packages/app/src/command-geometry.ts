import { boundaryPositions, buildScene, frameBoundaryGrowthCommands, groupItemGeometry, type BuildSceneInput } from '@dinkster/canvas'
import { jsonSameValue, subgraphDefIdOf, type BoundaryPositionResolver, type CommandInvocation, type GroupGeometryResolver, type Json, type JsonObject, type NodeHeightResolver, type WorkflowDocument } from '@dinkster/core'

/** Boundary edits keep each open use's body fixed in the edit's undo step. */
export function boundaryFrameGrowth(before: WorkflowDocument, after: WorkflowDocument,
  invocation: CommandInvocation, input: (document: WorkflowDocument, graphId: string) => BuildSceneInput): CommandInvocation[] {
  const editsBoundary = (edit: CommandInvocation): boolean => edit.command.startsWith('boundary.') ||
    edit.command === 'batch' && Array.isArray((edit.params as JsonObject)?.invocations) &&
      ((edit.params as JsonObject).invocations as unknown as CommandInvocation[]).some(editsBoundary)
  if (!editsBoundary(invocation)) return []
  const changed = new Set<string>(Object.values(before.graphs).filter((graph) =>
    !jsonSameValue(graph.boundary as unknown as Json, after.graphs[graph.id]?.boundary as unknown as Json)).map((graph) => graph.id))
  if (changed.size === 0) return []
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
  return [...growth.values()]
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
