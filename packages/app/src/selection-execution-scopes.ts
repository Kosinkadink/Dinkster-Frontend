import {
  analyzeSelectionExecution, asNodeId, boundaryItems, companionSourcesOf, compile, defaultValuesOf, documentResolver,
  occurrencesForView, parseOccurrenceKey, schemaForEditorRole, scopeClosure, setLocale, subgraphDefIdOf, t,
  type CompileArtifact, type CompileInput, type CompileResult, type ExecutionScope, type Json, type NodeId, type NodeSchema, type Occurrence,
  type SchemaResolver, type SelectionExecutionAnalysis, type WorkflowDocument,
} from '@dinkster/core'
import type { ViewRead } from './workflow-view-worker.js'
import { liveExactnessFor } from './companion-display.js'
import { pictureDescriptorFacts, videoInputFacts } from './video-frames.js'
import { videoTiming } from './video-preview.js'

export interface SelectionExecutionScopes {
  readonly analysis: SelectionExecutionAnalysis
  readonly upTo?: ExecutionScope
  readonly between?: ExecutionScope
  readonly fromOnwards?: ExecutionScope
  readonly upToReason?: string
  readonly betweenReason?: string
  readonly fromOnwardsReason?: string
}

export interface SelectionScopesInput {
  readonly document: WorkflowDocument
  readonly schemas: ReadonlyMap<string, NodeSchema>
  readonly virtualSchemas: ReadonlyMap<string, NodeSchema>
  readonly typeDisplayNames: SchemaResolver['typeDisplayNames']
  readonly typeAcceptance: ReturnType<NonNullable<SchemaResolver['typeAcceptance']>>
  readonly revision: number
  readonly connection: CompileInput['connection']
  readonly schemaHash: string
  readonly graphFeatures: CompileInput['graphFeatures']
  readonly nodeIds: readonly string[]
  readonly locale: string
  readonly heldFacts: boolean
  readonly graphStack: readonly string[]
  readonly path: readonly string[] | undefined
  readonly listCountChoices?: CompileInput['listCountChoices']
  readonly listCountFallback?: CompileInput['listCountFallback']
  readonly execution?: {
    readonly artifact: CompileArtifact
    readonly connection: CompileInput['connection']
    readonly runtimeIds: readonly string[]
    readonly outputs: Readonly<Record<string, Readonly<Record<string, unknown>>>>
  }
}

export type ComparisonCompileInput = Omit<SelectionScopesInput, 'nodeIds'>

function workerCompileContext(input: ComparisonCompileInput, read?: (query: ViewRead) => unknown) {
  setLocale(input.locale)
  const document = input.document
  const base = Object.assign((type: string) => input.schemas.get(type), {
    typeDisplayNames: input.typeDisplayNames, typeAcceptance: () => input.typeAcceptance,
    forEditorRole: (role: string) => schemaForEditorRole(input.schemas.values(), role),
  })
  const compileResolve = Object.assign((type: string) => input.virtualSchemas.get(type) ?? base(type), {
    typeDisplayNames: input.typeDisplayNames, typeAcceptance: base.typeAcceptance,
    forEditorRole: (role: string) => schemaForEditorRole(input.virtualSchemas.values(), role) ?? base.forEditorRole(role),
  })
  const ask = (method: string, args: readonly unknown[]): unknown => read?.({ key: JSON.stringify([method, args]), method, args })
  const compileInput = { document, revision: input.revision, connection: input.connection,
    schemaHash: input.schemaHash, resolve: compileResolve,
    ...(input.listCountChoices === undefined ? {} : { listCountChoices: input.listCountChoices }),
    ...(input.listCountFallback === undefined ? {} : { listCountFallback: input.listCountFallback }),
    listCountEstimateOf: (...args: Parameters<NonNullable<CompileInput['listCountEstimateOf']>>) => ask('listCount', args) as ReturnType<NonNullable<CompileInput['listCountEstimateOf']>>,
    ...(input.graphFeatures ? { graphFeatures: input.graphFeatures } : {}),
    lookupAnswers: (...args: Parameters<NonNullable<CompileInput['lookupAnswers']>>) => ask('lookup', args) as ReturnType<NonNullable<CompileInput['lookupAnswers']>>,
    fileFacts: (...args: Parameters<NonNullable<CompileInput['fileFacts']>>) => ask('file', args) as ReturnType<NonNullable<CompileInput['fileFacts']>>,
  }
  let comparison: ReturnType<typeof compile> | undefined
  let compared = false
  const inputFacts: NonNullable<CompileInput['inputFacts']> = (graphId, nodeId, path) => {
    if (!input.heldFacts) return undefined
    const graph = document.graphs[graphId]
    if (!graph) return undefined
    const chosen = videoInputFacts(graph, base, compileInput.fileFacts, nodeId, path)
    if (chosen && !chosen.pending?.length) return chosen
    const execution = input.execution
    if (!execution || !input.path || execution.connection !== input.connection ||
      execution.artifact.snapshot.lineage !== document.lineage) return chosen
    const depth = input.graphStack.lastIndexOf(graphId)
    if (depth < 0) return chosen
    const source = companionSourcesOf(graph, undefined, (id, valueKey) => {
      const node = graph.nodes[id], schema = node && base(node.type)
      return schema ? defaultValuesOf(schema)[valueKey] as Json | undefined : undefined
    }, base).get(nodeId)?.get(path)
    if (source?.kind !== 'producer') return chosen
    if (!compared) {
      compared = true
      comparison = compile({ ...compileInput, scope: execution.artifact.scope, inputFacts: () => undefined })
      if (comparison.ok && execution.artifact.dinksterGraph && comparison.artifact.semanticHash !== execution.artifact.semanticHash) comparison = undefined
    }
    if (!comparison?.ok) return chosen
    const ids = occurrencesForView({ instancePath: input.path.slice(0, depth), runtimeIds: new Set(execution.runtimeIds),
      toSource: execution.artifact.provenance.toSource }).own.get(asNodeId(source.node)) ?? []
    const runtimeId = ids.length === 1 ? ids[0] : undefined
    if (!runtimeId || liveExactnessFor(comparison.artifact, execution.artifact)?.(runtimeId) !== true) return chosen
    const descriptor = execution.outputs[runtimeId]?.[execution.artifact.provenance.outputAliases?.[runtimeId]?.[source.output] ?? source.output]
    const picture = pictureDescriptorFacts(descriptor)
    if (picture) return picture
    if (typeof descriptor !== 'object' || descriptor === null || Array.isArray(descriptor)) return chosen
    const value = descriptor as Record<string, unknown>
    if (value['typeId'] !== 'VIDEO' || typeof value['meta'] !== 'object' || value['meta'] === null || Array.isArray(value['meta'])) return chosen
    const { frameCount, frameCountKind: _kind, ...numeric } = videoTiming(value['meta'] as Record<string, unknown>)
    return { ...numeric, ...(frameCount === undefined ? {} : { frames: frameCount }) }
  }
  return { document, base, compileInput, inputFacts }
}

/** Full-scope comparison compile for nonblocking availability and live-recipe checks. */
export function comparisonCompile(input: ComparisonCompileInput, read?: (query: ViewRead) => unknown): CompileResult {
  const { compileInput, inputFacts } = workerCompileContext(input, read)
  return compile({
    ...compileInput,
    scope: { kind: 'full' },
    inputFacts,
    pickCandidate: () => 0,
  })
}

/** Full would-run projection without compiling on the page's rendering path. */
export function fullScopeClosure(input: ComparisonCompileInput, read?: (query: ViewRead) => unknown) {
  const { compileInput, inputFacts } = workerCompileContext(input, read)
  return scopeClosure({ ...compileInput, scope: { kind: 'full' }, inputFacts }) ?? null
}

/** Availability and queue-time validation use the same target-backend closure rules. */
export function selectionExecutionScopes(input: SelectionScopesInput, read?: (query: ViewRead) => unknown): SelectionExecutionScopes | undefined {
  const { document, base, compileInput, inputFacts } = workerCompileContext(input, read)
  const def = document.graphs[document.root]
  if (!def) return undefined
  const analysis = analyzeSelectionExecution(def, input.nodeIds.filter((id) => {
    const node = def.nodes[id]
    return node?.virtual !== true || input.virtualSchemas.get(node.type)?.virtual !== true
  }))
  if (analysis.selected.size === 0) return { analysis }
  const resolve = documentResolver(document, base)
  const expand = (nodeId: string, outputsOnly: boolean): Occurrence[] => {
    const targets: Occurrence[] = []
    const visit = (graphId: string, path: NodeId[], id: string): void => {
      const node = document.graphs[graphId]?.nodes[id]
      if (!node) return
      const childId = subgraphDefIdOf(node.type)
      if (!childId) {
        targets.push({ instancePath: path, node: asNodeId(id) })
        return
      }
      const child = document.graphs[childId]
      if (!child) return
      const childPath = [...path, asNodeId(id)]
      const childTargets = new Set(outputsOnly ? [] : boundaryItems(child.boundary, 'outputs').flatMap((item) => item.binds.kind === 'unbound' ? [] : [item.binds.node]) ?? [])
      for (const inner of Object.values(child.nodes)) if (resolve(inner.type)?.isOutputNode) childTargets.add(inner.id)
      for (const childTarget of [...childTargets].sort()) visit(childId, childPath, childTarget)
    }
    visit(document.root, [], nodeId)
    return targets
  }
  const scope = (ids: Iterable<string>, outputsOnly = false): ExecutionScope | undefined => {
    const targets = [...ids].flatMap((id) => expand(id, outputsOnly)).filter((target, index, all) =>
      all.findIndex((candidate) => candidate.node === target.node &&
        candidate.instancePath.length === target.instancePath.length &&
        candidate.instancePath.every((id, i) => id === target.instancePath[i])) === index)
    return targets.length > 0 ? { kind: 'partial', targets } : undefined
  }
  const outputIds = [...analysis.downstream].filter((id) => resolve(def.nodes[id]!.type)?.isOutputNode === true).sort()
  const selectedCycle = [...analysis.selected].some((id) => analysis.cyclicNodes.has(id))
  const upToRootCycle = [...analysis.upstream].some((id) => analysis.cyclicNodes.has(id))
  const outputRootCycle = [...analysis.upstreamOf(outputIds)].some((id) => analysis.cyclicNodes.has(id))
  const cycleNodesByGraph = new Map<string, ReadonlySet<string>>()
  const cycleNodesFor = (graphId: string): ReadonlySet<string> => {
    let cycleNodes = cycleNodesByGraph.get(graphId)
    if (!cycleNodes) {
      const graph = document.graphs[graphId]
      cycleNodes = graph ? analyzeSelectionExecution(graph, []).cyclicNodes : new Set()
      cycleNodesByGraph.set(graphId, cycleNodes)
    }
    return cycleNodes
  }
  const closureContainsCycle = (included: ReadonlySet<string>): boolean => {
    for (const key of included) {
      const occurrence = parseOccurrenceKey(key)
      let graphId: string = document.root
      for (const instanceId of occurrence.instancePath) {
        if (cycleNodesFor(graphId).has(instanceId)) return true
        const childId = subgraphDefIdOf(document.graphs[graphId]?.nodes[instanceId]?.type ?? '')
        if (!childId) break
        graphId = childId
      }
      if (cycleNodesFor(graphId).has(occurrence.node)) return true
    }
    return false
  }
  const inspect = (candidate: ExecutionScope | undefined) => {
    if (!candidate) return undefined
    const closure = scopeClosure({ ...compileInput, scope: candidate, inputFacts })
    return closure ? { scope: candidate, cyclic: closureContainsCycle(closure.included) } : undefined
  }
  const inspectedUpTo = inspect(scope(analysis.first))
  const inspectedBetween = inspect(analysis.contiguous ? scope(analysis.sinks) : undefined)
  const inspectedFromOnwards = inspect(scope(outputIds, true))
  const upToReason = analysis.first.length === 0 || selectedCycle ? t('canvas.hover.scope.selectionCycle')
    : upToRootCycle || inspectedUpTo?.cyclic ? t('canvas.hover.scope.upstreamCycle')
      : !inspectedUpTo ? t('canvas.hover.scope.noTargets') : undefined
  const fromOnwardsReason = outputIds.length === 0 ? t('canvas.hover.scope.noOutput')
    : outputRootCycle || inspectedFromOnwards?.cyclic ? t('canvas.hover.scope.downstreamCycle')
      : !inspectedFromOnwards ? t('canvas.hover.scope.noTargets') : undefined
  const betweenReason = selectedCycle ? t('canvas.hover.scope.rangeCycle')
    : !analysis.contiguous ? t('canvas.hover.scope.contiguous')
      : !inspectedBetween ? t('canvas.hover.scope.noTargets')
        : inspectedBetween.cyclic ? t('canvas.hover.scope.rangeCycle') : undefined
  return { analysis,
    ...(upToReason === undefined && inspectedUpTo ? { upTo: inspectedUpTo.scope } : {}),
    ...(betweenReason === undefined && inspectedBetween ? { between: inspectedBetween.scope } : {}),
    ...(fromOnwardsReason === undefined && inspectedFromOnwards ? { fromOnwards: inspectedFromOnwards.scope } : {}),
    ...(upToReason ? { upToReason } : {}), ...(betweenReason ? { betweenReason } : {}),
    ...(fromOnwardsReason ? { fromOnwardsReason } : {}),
  }
}
