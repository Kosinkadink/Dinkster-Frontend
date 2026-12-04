import { defaultTokens, type BuildSceneInput, type WidgetMeasure } from '@dinkster/canvas'
import {
  asNodeId, coreCommandRegistry, DocumentStore, documentResolver, occurrenceDynamicView, schemaForEditorRole, setLocale,
  type CommandInvocation, type DocumentCommandEvaluator, type NodeSchema, type SchemaResolver, type WorkflowDocument,
} from '@dinkster/core'
import { commandGeometry } from './command-geometry.js'
import type { ViewRead } from './workflow-view-worker.js'

export interface WorkflowCommandInput {
  readonly document: WorkflowDocument
  readonly schemas: ReadonlyMap<string, NodeSchema>
  readonly invocation: CommandInvocation
  readonly typeDisplayNames: SchemaResolver['typeDisplayNames']
  readonly typeAcceptance: ReturnType<NonNullable<SchemaResolver['typeAcceptance']>>
  readonly locale: string
  readonly seedControllerEnabled: boolean
  readonly graphId: string
  readonly path: readonly string[]
}
export type WorkflowCommandResult = Awaited<ReturnType<DocumentCommandEvaluator>>

/** Commands, start states, geometry and invariant checks run with captured host measurements. */
export function workflowCommand(input: WorkflowCommandInput, read?: (query: ViewRead) => unknown): WorkflowCommandResult {
  setLocale(input.locale)
  const ask = (method: string, args: readonly unknown[]): unknown => read?.({ key: JSON.stringify([method, args]), method, args })
  const base = Object.assign((type: string) => input.schemas.get(type), {
    forEditorRole: (role: string) => schemaForEditorRole(input.schemas.values(), role),
    typeDisplayNames: input.typeDisplayNames, typeAcceptance: () => input.typeAcceptance,
  })
  const widgetMeasure: WidgetMeasure = (spec) => ask('widgetMeasure', [spec]) as ReturnType<WidgetMeasure>
  widgetMeasure.representations = (spec) => ask('representations', [spec]) as ReturnType<NonNullable<WidgetMeasure['representations']>>
  widgetMeasure.unavailable = (spec) => ask('unavailable', [spec]) as boolean
  const geometry = commandGeometry((document, graphId): BuildSceneInput => {
    const path = input.graphId === graphId ? input.path : []
    const resolve = documentResolver(document, base)
    return {
      document, graphId, resolve, tokens: defaultTokens,
      measure: (text, role) => ask('measure', [text, role]) as number ?? 0,
      widgetMeasure, seedControllerEnabled: input.seedControllerEnabled,
      renderVirtualNode: (node) => ask('virtual', [node]) as ReturnType<NonNullable<BuildSceneInput['renderVirtualNode']>>,
      occurrenceView: occurrenceDynamicView(document, resolve, path, path.length === 0 ? graphId : document.root),
      ...(path.length === 0 ? {} : { occurrence: {
        owner: { instancePath: path.slice(0, -1).map(asNodeId), node: asNodeId(path[path.length - 1]!) },
        plannerAvailable: false,
      } }),
    }
  })
  const store = new DocumentStore(input.document, coreCommandRegistry([], base), 0, undefined,
    () => ({ kind: 'initial', schemaResolverFor: (document) => documentResolver(document, base) }),
    undefined, geometry.boundaryPositionsFor, geometry.nodeHeightFor, geometry.groupGeometryFor)
  // Session history belongs to the caller, not the detached evaluation store.
  const { historyGroup: _historyGroup, ...invocation } = input.invocation
  const result = store.dispatch(invocation)
  return result.ok ? { ok: true, forward: result.forward, inverse: result.inverse, diagnostics: result.diagnostics } : result
}
