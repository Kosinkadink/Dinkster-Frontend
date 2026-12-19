import type { Scene } from '@dinkster/canvas'

/** Fixed wiring diagrams have no execution host to supply incidental results. */
export function staticDiagram(scene: Scene): Scene {
  return { ...scene, nodes: scene.nodes.map((node) => {
    if (!node.incidentalPreview) return node
    const { previewCapable, incidentalPreview, ...diagramNode } = node
    return diagramNode
  }) }
}
