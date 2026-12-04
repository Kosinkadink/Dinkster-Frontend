import { boundaryPositions, buildScene, groupItemGeometry, type BuildSceneInput } from '@dinkster/canvas'
import type { BoundaryPositionResolver, GroupGeometryResolver, NodeHeightResolver, WorkflowDocument } from '@dinkster/core'

/** Live and background commands use the same natural and persisted geometry. */
export function commandGeometry(input: (document: WorkflowDocument, graphId: string) => BuildSceneInput): {
  boundaryPositionsFor: BoundaryPositionResolver
  nodeHeightFor: NodeHeightResolver
  groupGeometryFor: GroupGeometryResolver
} {
  return {
    boundaryPositionsFor: (document, graphId) => boundaryPositions(input(document, graphId)),
    groupGeometryFor: (document, graphId) => groupItemGeometry(buildScene(input(document, graphId))),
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
