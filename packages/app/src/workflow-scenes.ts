import { buildScene, defaultTokens, type BuildSceneInput, type Scene, type WidgetMeasure } from '@dinkster/canvas'
import {
  documentResolver, occurrenceDynamicView, setLocale, subgraphDefIdOf,
  type NodeSchema, type SchemaResolver, type WorkflowDocument,
} from '@dinkster/core'
import type { ViewRead } from './workflow-view-worker.js'

export interface WorkflowScenesInput {
  readonly document: WorkflowDocument
  readonly schemas: ReadonlyMap<string, NodeSchema>
  readonly typeDisplayNames: SchemaResolver['typeDisplayNames']
  readonly typeAcceptance: ReturnType<NonNullable<SchemaResolver['typeAcceptance']>>
  readonly locale: string
  readonly seedControllerEnabled: boolean
  readonly schemasPending: boolean
  readonly current: { readonly scene: Scene; readonly path: readonly string[] }
  readonly live: boolean
}
export type WorkflowScenes = readonly { readonly scene: Scene; readonly path: readonly string[] }[]

/** Other graph occurrences are diagnostic views, not the canvas's input geometry. */
export function workflowScenes(input: WorkflowScenesInput, read?: (query: ViewRead) => unknown): WorkflowScenes {
  setLocale(input.locale)
  const ask = (method: string, args: readonly unknown[]): unknown => read?.({ key: JSON.stringify([method, args]), method, args })
  const base = Object.assign((type: string) => input.schemas.get(type), {
    typeDisplayNames: input.typeDisplayNames, typeAcceptance: () => input.typeAcceptance,
  })
  const resolve = documentResolver(input.document, base)
  const widgetMeasure: WidgetMeasure = (spec) => ask('widgetMeasure', [spec]) as ReturnType<WidgetMeasure>
  widgetMeasure.representations = (spec) => ask('representations', [spec]) as ReturnType<NonNullable<WidgetMeasure['representations']>>
  widgetMeasure.unavailable = (spec) => ask('unavailable', [spec]) as boolean
  const result: { scene: Scene; path: readonly string[] }[] = []
  const visit = (graphId: string, path: readonly string[], ancestors: ReadonlySet<string>): void => {
    if (ancestors.has(graphId)) return
    const scene = graphId === input.current.scene.graphId && JSON.stringify(path) === JSON.stringify(input.current.path)
      ? input.current.scene : buildScene({
        document: input.document, graphId, resolve, schemasPending: input.schemasPending,
        tokens: { ...defaultTokens, typeDisplayNames: input.typeDisplayNames },
        seedControllerEnabled: input.seedControllerEnabled,
        measure: (text, role) => ask('measure', [text, role]) as number ?? 0,
        widgetMeasure,
        ...(input.live ? {
          lookupAnswers: (lookup, args) => ask('lookup', [lookup, args]) as ReturnType<NonNullable<BuildSceneInput['lookupAnswers']>>,
          fileFacts: (digest) => ask('file', [digest]) as ReturnType<NonNullable<BuildSceneInput['fileFacts']>>,
          inputFacts: (nodeId, field) => ask('input', [graphId, nodeId, field]) as ReturnType<NonNullable<BuildSceneInput['inputFacts']>>,
        } satisfies Partial<BuildSceneInput> : {}),
        storedValueProblem: (row, value) => ask('problem', [graphId, path, row, value]) as boolean,
        occurrenceView: occurrenceDynamicView(input.document, resolve, path),
      })
    result.push({ scene, path })
    for (const node of Object.values(input.document.graphs[graphId]?.nodes ?? {})) {
      const child = subgraphDefIdOf(node.type)
      if (child !== undefined) visit(child, [...path, node.id], new Set([...ancestors, graphId]))
    }
  }
  visit(input.document.root, [], new Set())
  return result
}
