import { structuralEqual, type Scene, type SceneNode } from '@dinkster/canvas'
import type { WorkflowScenes } from './workflow-scenes.js'

interface SceneUpdate {
  readonly previous?: number
  readonly entry: Partial<Omit<WorkflowScenes[number], 'scene'>>
  readonly fields: Partial<Omit<Scene, 'nodes'>>
  readonly nodes?: readonly (SceneNode | number)[]
}

function changedFields<T extends object>(before: T | undefined, after: T): Partial<T> {
  return Object.fromEntries([...new Set([...Object.keys(before ?? {}), ...Object.keys(after)])]
    .filter((key) => before === undefined || !structuralEqual(before[key as keyof T], after[key as keyof T]))
    .map((key) => [key, after[key as keyof T]])) as Partial<T>
}

/** Only changed scene fields and nodes cross the worker boundary. */
export class WorkflowSceneSender {
  private previous: WorkflowScenes = []

  send(result: WorkflowScenes): readonly SceneUpdate[] {
    const key = (entry: WorkflowScenes[number]): string => JSON.stringify([entry.scene.graphId, entry.path])
    const indices = new Map(this.previous.map((entry, index) => [key(entry), index]))
    const updates = result.map((entry): SceneUpdate => {
      const previous = indices.get(key(entry))
      const before = previous === undefined ? undefined : this.previous[previous]
      const nodeIndices = new Map(before?.scene.nodes.map((node, index) => [node.id, index]))
      const nodes = entry.scene.nodes.map((node) => {
        const index = nodeIndices.get(node.id)
        return index !== undefined && structuralEqual(before!.scene.nodes[index], node) ? index : node
      })
      const { nodes: _nodes, ...fields } = entry.scene
      const { nodes: _oldNodes, ...oldFields } = before?.scene ?? { nodes: [] }
      const { scene: _scene, ...rest } = entry
      const { scene: _oldScene, ...oldRest } = before ?? { scene: undefined }
      return {
        ...(previous === undefined ? {} : { previous }),
        entry: changedFields(before === undefined ? undefined : oldRest, rest),
        fields: changedFields(before === undefined ? undefined : oldFields, fields),
        ...(before !== undefined && nodes.length === before.scene.nodes.length && nodes.every((node, index) => node === index)
          ? {} : { nodes }),
      }
    })
    this.previous = result
    return updates
  }
}

/** Decode every reply in stream order, including replies superseded before painting. */
export function receiveWorkflowScenes(previous: WorkflowScenes | undefined, value: unknown): WorkflowScenes {
  const result = (value as readonly SceneUpdate[]).map((update) => {
    const before = update.previous === undefined ? undefined : previous![update.previous]!
    const nodes = update.nodes?.map((node) => typeof node === 'number' ? before!.scene.nodes[node]! : node)
    const scene = before !== undefined && nodes === undefined && Object.keys(update.fields).length === 0
      ? before.scene : { ...before?.scene, ...update.fields, ...(nodes === undefined ? {} : { nodes }) } as Scene
    return before !== undefined && scene === before.scene && Object.keys(update.entry).length === 0
      ? before : { ...before, ...update.entry, scene } as WorkflowScenes[number]
  })
  return previous !== undefined && result.length === previous.length && result.every((entry, index) => entry === previous[index])
    ? previous : result
}
