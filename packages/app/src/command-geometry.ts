import { boundaryPositions, buildScene, frameBoundaryGrowthCommands, groupItemGeometry, type BuildSceneInput } from '@dinkster/canvas'
import { subgraphDefIdOf, type BoundaryPositionResolver, type CommandInvocation, type GroupGeometryResolver, type NodeHeightResolver, type WorkflowDocument } from '@dinkster/core'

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
