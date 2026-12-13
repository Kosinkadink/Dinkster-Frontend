import {
  asNodeId, companionSourcesOf, defaultNumberProblems, documentNodeResolver, documentResolver, isSaveTarget, occurrenceDynamicView, schemaForEditorRole, storedNumberFixes, storedRuleFixes,
  storedSaveTargetFixes, subgraphDefIdOf,
  type ActionViewHost, type CompanionSourceMap, type Diagnostic, type NodeSchema, type SchemaResolver, type StepPlace, type StoredProblemFix,
  type StoredSaveTargetFix, type WorkflowDocument,
} from '@dinkster/core'

export interface WorkflowProblemInput {
  readonly document: WorkflowDocument
  readonly schemas: ReadonlyMap<string, NodeSchema>
  readonly typeDisplayNames: SchemaResolver['typeDisplayNames']
  readonly typeAcceptance: ReturnType<NonNullable<SchemaResolver['typeAcceptance']>>
  readonly numbersOnly?: boolean
}

export interface WorkflowProblems {
  readonly fixes: readonly StoredProblemFix[]
  readonly saveTargets: readonly StoredSaveTargetFix[]
  readonly companions: ReadonlyMap<string, CompanionSourceMap>
  readonly defaultNumbers?: readonly Diagnostic[]
}

export function scanWorkflowProblems(input: WorkflowProblemInput, reads: Pick<ActionViewHost, 'lookupAnswers' | 'fileFacts'>): WorkflowProblems {
  const { document, schemas, numbersOnly = false } = input
  const base = Object.assign((type: string) => schemas.get(type), {
    forEditorRole: (role: string) => schemaForEditorRole(schemas.values(), role),
    typeDisplayNames: input.typeDisplayNames,
    typeAcceptance: () => input.typeAcceptance,
  })
  const resolve = documentResolver(document, base)
  const resolveNode = documentNodeResolver(document, base)
  const occurrences = new Map<string, ReturnType<typeof occurrenceDynamicView>>()
  const host: ActionViewHost = {
    ...reads,
    schemaResolverFor: () => resolve,
    schemaOf: (_, graph, node, path) => resolveNode(graph, node, path?.map(asNodeId)),
    occurrenceViewFor: (_, path) => {
      const key = JSON.stringify(path)
      let occurrence = occurrences.get(key)
      if (occurrence === undefined) {
        occurrence = occurrenceDynamicView(document, resolve, path, document.root, resolveNode)
        occurrences.set(key, occurrence)
      }
      return occurrence
    },
  }
  function *visit(graphId: string, instancePath: readonly string[], ancestors: ReadonlySet<string>): Generator<StepPlace> {
    if (ancestors.has(graphId)) return
    for (const node of Object.values(document.graphs[graphId]?.nodes ?? {})) {
      yield { graphId, nodeId: node.id, instancePath }
      const child = subgraphDefIdOf(node.type)
      if (child !== undefined) yield *visit(child, [...instancePath, node.id], new Set([...ancestors, graphId]))
    }
  }
  function *places(): Generator<StepPlace> {
    yield *visit(document.root, [], new Set())
    for (const graph of Object.keys(document.graphs)) if (graph !== document.root) yield *visit(graph, [], new Set())
  }
  const fixes = new Map<string, StoredProblemFix>()
  const saveTargets = new Map<string, StoredSaveTargetFix>()
  const defaultNumbers: Diagnostic[] = []
  let companions: Map<string, CompanionSourceMap> | undefined
  const occurrenceCauses = new Set<string>()
  const checkSaveTargets = !numbersOnly && Object.values(document.graphs).some(graph =>
    Object.values(graph.nodes).some(node => Object.values(node.values).some(isSaveTarget)))
  for (const place of places()) {
    const schema = schemas.get(document.graphs[place.graphId]!.nodes[place.nodeId]!.type)
    const checkRules = !numbersOnly && (schema === undefined || (schema.validate?.length ?? 0) > 0)
    if (!numbersOnly) defaultNumbers.push(...defaultNumberProblems(document, place, host))
    for (const fix of [...storedNumberFixes(document, place, host), ...(checkRules ? storedRuleFixes(document, place, host) : [])]) {
      const cause = JSON.stringify([place.graphId, place.nodeId, fix.kind, fix.kind === 'rule' ? fix.rule : fix.valueKey, fix.stamp])
      if (place.instancePath?.length) occurrenceCauses.add(cause)
      else if (place.graphId !== document.root && occurrenceCauses.has(cause)) continue
      const key = JSON.stringify([place.graphId, place.instancePath ?? [], place.nodeId, fix.kind, fix.kind === 'rule' ? fix.rule : fix.valueKey])
      if (!fixes.has(key)) fixes.set(key, fix)
    }
    for (const fix of checkSaveTargets ? storedSaveTargetFixes(document, place, host, new Set()) : []) {
      const key = JSON.stringify([place.graphId, place.instancePath, place.nodeId, fix.valueKey])
      if (!saveTargets.has(key)) saveTargets.set(key, fix)
    }
  }
  return { fixes: [...fixes.values()], saveTargets: [...saveTargets.values()], defaultNumbers,
    // Edit checks need fixes, not the linked values displayed by the Problems view.
    // Reading or transferring the complete result still includes those values.
    get companions() {
      if (companions !== undefined) return companions
      companions = new Map()
      if (!numbersOnly) for (const place of places()) {
        const occurrence = JSON.stringify([place.graphId, place.instancePath ?? []])
        if (!companions.has(occurrence)) companions.set(occurrence, companionSourcesOf(document.graphs[place.graphId]!,
          undefined, undefined, resolve, { document, instancePath: place.instancePath ?? [] }))
      }
      return companions
    },
  }
}
