import {
  createReplacementRegistry, registerSchemaRules, replacementInvocation, scanReplacements,
  type CommandInvocation, type Diagnostic, type NodeReplacePlan, type NodeSchema, type ReplacementRule,
  type SchemaResolver, type WorkflowDocument,
} from '@dinkster/core'

export interface WorkflowReplacementsInput {
  readonly document: WorkflowDocument
  readonly schemas: ReadonlyMap<string, NodeSchema>
  readonly extraRules: readonly { readonly layer: 'pack' | 'core'; readonly rule: ReplacementRule }[]
  readonly typeDisplayNames: SchemaResolver['typeDisplayNames']
  readonly typeAcceptance: ReturnType<NonNullable<SchemaResolver['typeAcceptance']>>
}

export interface WorkflowReplacements {
  readonly items: readonly {
    readonly graphId: string
    readonly nodeId: string
    readonly terminalType: string
    readonly plans: readonly NodeReplacePlan[]
  }[]
  readonly invocation: CommandInvocation | undefined
  readonly diagnostics: readonly Diagnostic[]
}

/** Planning and guarded command recomposition share one captured registry. */
export function workflowReplacements(input: WorkflowReplacementsInput): WorkflowReplacements {
  const resolve = Object.assign((type: string) => input.schemas.get(type), {
    typeDisplayNames: input.typeDisplayNames, typeAcceptance: () => input.typeAcceptance,
  })
  const registry = createReplacementRegistry()
  const diagnostics = [...registerSchemaRules(registry, input.schemas.values())]
  for (const { layer, rule } of input.extraRules) diagnostics.push(...registry.register(layer, rule))
  const items = scanReplacements(input.document, registry, resolve, input.schemas.values()).filter((item) => item.hops.length > 0)
  return { items: items.map(({ graphId, nodeId, terminalType, hops }) => ({
    graphId, nodeId, terminalType, plans: hops.map(({ plan }) => plan),
  })), diagnostics,
    invocation: items.length === 0 ? undefined : replacementInvocation(items, input.document, resolve, input.schemas.values()) }
}
