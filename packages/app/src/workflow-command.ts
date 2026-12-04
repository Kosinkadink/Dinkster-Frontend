import { defaultTokens, type BuildSceneInput, type WidgetMeasure } from '@dinkster/canvas'
import { lookupArgsJson } from '@dinkster/client'
import {
  asNodeId, coreCommandRegistry, DocumentStore, documentNodeResolver, documentResolver, occurrenceDynamicView, onEditParts, schemaForEditorRole, setLocale,
  type ActionViewHost, type CommandInvocation, type DocumentCommandEvaluator, type NodeSchema, type SchemaResolver, type StoredNumberFix, type WorkflowDocument,
} from '@dinkster/core'
import { commandGeometry } from './command-geometry.js'
import { scanWorkflowProblems } from './workflow-problem-scan.js'
import type { ViewRead } from './workflow-view-worker.js'

export interface WorkflowCommandInput {
  readonly document: WorkflowDocument
  readonly schemas: ReadonlyMap<string, NodeSchema>
  readonly virtualSchemas?: ReadonlyMap<string, NodeSchema>
  readonly invocation: CommandInvocation
  readonly typeDisplayNames: SchemaResolver['typeDisplayNames']
  readonly typeAcceptance: ReturnType<NonNullable<SchemaResolver['typeAcceptance']>>
  readonly locale: string
  readonly seedControllerEnabled: boolean
  readonly graphId: string
  readonly path: readonly string[]
  readonly analyzeEdit?: boolean
  readonly actionSchemasAvailable?: boolean
  readonly checkNumbers?: boolean
}
export interface WorkflowEditAnalysis {
  readonly parts: ReturnType<typeof onEditParts>
  readonly beforeNumberFixes: readonly StoredNumberFix[]
  readonly afterNumberFixes: readonly StoredNumberFix[]
}
export type WorkflowCommandResult = Awaited<ReturnType<DocumentCommandEvaluator>> & { readonly analysis?: WorkflowEditAnalysis }

/** Commands, start states, geometry and invariant checks run with captured host measurements. */
export function workflowCommand(input: WorkflowCommandInput, read?: (query: ViewRead) => unknown): WorkflowCommandResult {
  setLocale(input.locale)
  const ask = (method: string, args: readonly unknown[]): unknown => read?.({ key: JSON.stringify([method, args]), method, args })
  const base = Object.assign((type: string) => input.virtualSchemas?.get(type) ?? input.schemas.get(type), {
    forEditorRole: (role: string) => schemaForEditorRole(input.virtualSchemas?.values() ?? [], role) ?? schemaForEditorRole(input.schemas.values(), role),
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
  if (!result.ok) return result
  let analysis: WorkflowEditAnalysis | undefined
  if (input.analyzeEdit && result.forward.length > 0) {
    const schemas = input.actionSchemasAvailable === false ? new Map<string, NodeSchema>() : input.schemas
    const actionBase = Object.assign((type: string) => schemas.get(type), {
      forEditorRole: (role: string) => schemaForEditorRole(schemas.values(), role),
      typeDisplayNames: input.typeDisplayNames, typeAcceptance: () => input.typeAcceptance,
    })
    const reads: Pick<ActionViewHost, 'lookupAnswers' | 'fileFacts'> = {
      lookupAnswers: (lookup, args) => read?.({ key: lookupArgsJson(['lookup', lookup, args], true), method: 'lookup', args: [lookup, args] }) as ReturnType<NonNullable<ActionViewHost['lookupAnswers']>>,
      fileFacts: (digest) => ask('file', [digest]) as ReturnType<NonNullable<ActionViewHost['fileFacts']>>,
    }
    const host: ActionViewHost = { ...reads,
      schemaResolverFor: (document) => documentResolver(document, actionBase),
      schemaOf: (document, graph, node, path) => documentNodeResolver(document, actionBase)(graph, node, path?.map(asNodeId)),
    }
    const numbers = (document: WorkflowDocument): readonly StoredNumberFix[] => input.checkNumbers
      ? scanWorkflowProblems({ ...input, schemas, document }, reads, true).fixes.filter((fix): fix is StoredNumberFix => fix.kind === 'number') : []
    analysis = { parts: onEditParts(input.document, result.doc, invocation, host, input.path),
      beforeNumberFixes: numbers(input.document), afterNumberFixes: numbers(result.doc) }
  }
  return { ok: true, forward: result.forward, inverse: result.inverse, diagnostics: result.diagnostics,
    ...(analysis === undefined ? {} : { analysis }) }
}
