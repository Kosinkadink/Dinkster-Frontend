import {
  buildGraphConnectivity, companionSourcesOf, deriveMirrorEstimates, documentPrimitiveResolver,
  effectiveWidgetDefault, elabInputsOf, elaborateInterface, primitiveOf,
  valueKeyOf, withPrimitiveValue,
  type CompanionSourceMap, type ElaborateOptions, type GraphDef, type Json, type MirrorEstimateMap, type NodeId,
  type NodeSchema, type WorkflowDocument,
} from '@dinkster/core'
import type { ViewRead } from './workflow-view-worker.js'
import { videoInputFacts } from './video-frames.js'

export interface DisplayCompanionInput {
  readonly document: WorkflowDocument | undefined
  readonly def: GraphDef | undefined
  readonly instancePath: readonly string[] | undefined
  readonly schemas: ReadonlyMap<string, NodeSchema>
  /** Undefined for in-place frames, whose sources do not use outer scene rows. */
  readonly automaticValues: ReadonlyMap<string, ReadonlyMap<string, Json>> | undefined
  readonly mirrorPreviews?: boolean
  readonly hasExecution?: boolean
}

export interface DisplayCompanionResult {
  readonly sources: CompanionSourceMap
  readonly estimates?: MirrorEstimateMap
}

export interface DisplayCompanionSnapshot {
  readonly sources: CompanionSourceMap
  readonly estimates?: MirrorEstimateMap
  readonly pending: boolean
}

export function displayCompanionSources(input: DisplayCompanionInput, read?: (query: ViewRead) => unknown): DisplayCompanionResult {
  const { document, def, instancePath, automaticValues } = input
  if (def === undefined) return { sources: new Map() }
  const resolveSchema = (type: string) => input.schemas.get(type)
  const tapDefaults = new Map<string, ReadonlyMap<string, Json | undefined>>()
  let connectivity: ReturnType<typeof buildGraphConnectivity> | undefined
  let resolvePrimitive: ReturnType<typeof documentPrimitiveResolver> | undefined
  // Dynamic members and primitive fields use the same defaults their own
  // widget draws, including the automatic value selected for this occurrence.
  const tapValueOf = (nodeId: string, inputId: string) => {
    let defaults = tapDefaults.get(nodeId)
    if (defaults === undefined) {
      const resolved = new Map<string, Json | undefined>()
      const node = def.nodes[nodeId]
      let schema = node === undefined ? undefined : resolveSchema(node.type)
      const shape = schema && document !== undefined ? primitiveOf(schema) : undefined
      if (schema !== undefined && shape !== undefined && node !== undefined) {
        resolvePrimitive ??= documentPrimitiveResolver(document!, resolveSchema)
        const effective = resolvePrimitive(def.id, node, instancePath as readonly NodeId[] | undefined)
        if (effective !== undefined) schema = withPrimitiveValue(schema, shape, effective)
      }
      if (node !== undefined && schema !== undefined) {
        const items = elabInputsOf(elaborateInterface(schema, node,
          (connectivity ??= buildGraphConnectivity(def))(node.id), { promoteGhosts: false }))
        for (const item of items) {
          if (item.spec.widget === undefined) continue
          const key = valueKeyOf(item)
          const automatic = automaticValues?.get(nodeId)
          resolved.set(key, automatic?.has(key) ? automatic.get(key) : effectiveWidgetDefault(item.spec.widget))
        }
      }
      defaults = resolved
      tapDefaults.set(nodeId, defaults)
    }
    return defaults.get(inputId)
  }
  const occurrence = document === undefined || instancePath === undefined ? undefined : { document, instancePath }
  const sources = companionSourcesOf(def, undefined, automaticValues === undefined ? undefined : tapValueOf, resolveSchema, occurrence)
  const fileFacts: ElaborateOptions['fileFacts'] = read === undefined ? undefined : (digest) =>
    read({ key: JSON.stringify(['file', digest]), method: 'file', args: [digest] }) as ReturnType<NonNullable<ElaborateOptions['fileFacts']>>
  const estimates = input.mirrorPreviews === true
    ? deriveMirrorEstimates(def, resolveSchema, {
        ...(fileFacts === undefined ? {} : {
          fileFacts,
          inputFacts: (nodeId, inputId) => videoInputFacts(def, resolveSchema, fileFacts, nodeId, inputId),
        }),
        ...(input.hasExecution && read !== undefined ? {
          producerValue: (nodeId, outputId, path) => read({
            key: JSON.stringify(['producer', nodeId, outputId, path ?? null]),
            method: 'producer',
            args: [nodeId, outputId, path],
          }) as Json | undefined,
        } : {}),
        ...(occurrence === undefined ? {} : { occurrence }),
      })
    : undefined
  return { sources, ...(estimates === undefined ? {} : { estimates }) }
}
