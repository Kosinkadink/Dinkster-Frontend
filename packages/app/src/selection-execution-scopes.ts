import {
  occurrenceWalker, type OccurrenceWalker,
  analyzeSelectionExecution, asNodeId, asPortId, boundaryItems, canonicalJson, changedWorkflowParts, compile, compilePart, defaultValuesOf,
  documentOfParts, documentResolver, uncounted, workflowPartsWith,
  inputsOf, messagePlainText, occurrencesForView, outputsOf, parseOccurrenceKey, schemaForEditorRole, scopeClosure, setLocale, subgraphDefIdOf, t,
  occurrenceKey, semanticHashOf,
  type CompileArtifact, type Diagnostic, type NodeProgress, type CompileInput, type CompileResult, type ExecutionScope, type Json, type NodeId, type NodeSchema, type Occurrence,
  type PartRecipe, type Provenance, type SchemaResolver, type SelectionExecutionAnalysis, type WorkflowDocument, type WorkflowPart,
} from '@dinkster/core'
import type { ScopeHighlight } from '@dinkster/canvas'
import type { ViewRead } from './workflow-view-worker.js'
import { isAvailabilityProblem } from './availability-problems.js'
import { lastRunListCounts, liveExactnessFor, type LiveRecipe } from './companion-display.js'
import { pictureDescriptorFacts, videoFactsReader } from './video-frames.js'
import { videoTiming } from './video-preview.js'
import { portableWorkflow, workerFor, type MachinePlan } from './run-machines.js'
import { prepareWorkflow } from './workflow-preparation.js'
import { runModelReferences } from './workflow-asset-locations.js'
import { compilerProblemMessage, resolveNodeOccurrence } from './problem-display.js'

declare const __DINKSTER_COMPARE_INTERFACES__: boolean
const comparing = typeof __DINKSTER_COMPARE_INTERFACES__ !== 'undefined' && __DINKSTER_COMPARE_INTERFACES__

export interface SelectionExecutionScopes {
  readonly analysis: SelectionExecutionAnalysis
  readonly upTo?: ExecutionScope
  readonly between?: ExecutionScope
  readonly fromOnwards?: ExecutionScope
  readonly upToHighlight?: ScopeHighlight
  readonly betweenHighlight?: ScopeHighlight
  readonly fromOnwardsHighlight?: ScopeHighlight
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
  readonly listCountChoices?: CompileInput['listCountChoices']
  readonly execution?: {
    readonly artifact: CompileArtifact
    readonly connection: CompileInput['connection']
    readonly runtimeIds: readonly string[]
    readonly outputs: Readonly<Record<string, Readonly<Record<string, unknown>>>>
    readonly nodes: Readonly<Record<string, NodeProgress>>
  }
}

export type ComparisonCompileInput = Omit<SelectionScopesInput, 'nodeIds'>
export interface QueueCompileInput extends ComparisonCompileInput {
  readonly scope: ExecutionScope
  readonly executionBypass?: CompileInput['executionBypass']
  readonly machines: MachinePlan | undefined
  readonly requireLookupAnswers?: boolean
}

export function queueCompile(input: QueueCompileInput, read: (query: ViewRead) => unknown) {
  const { compileInput, inputFacts, base } = workerCompileContext(input, read)
  const { machines } = input
  const result = prepareWorkflow({
    ...compileInput, inputFacts, scope: input.scope, document: portableWorkflow(input.document),
    executionBypass: input.executionBypass,
    ...(machines && { workerForOccurrence: (occurrence) => workerFor(machines, occurrence) }),
    // The worker may repeat the compile as file facts arrive. Roll once for each selector.
    pickCandidate: ({ graph, selector, count }) => (read({
      method: 'pick', key: JSON.stringify(['pick', graph, selector, count]), args: [count],
    }) as number | undefined) ?? 0,
  }, undefined, input.requireLookupAnswers)
  return { result, models: result.ok ? runModelReferences(result.artifact.snapshot, base, compileInput.lookupAnswers) : [] }
}

/** A workflow to compile, with an earlier version of it to compare against. */
export type AvailabilityStandsInput = ComparisonCompileInput & { readonly beforeEdit?: WorkflowDocument }

const documentHashes = new WeakMap<WorkflowDocument, { readonly resolve: unknown; readonly hash: string }>()

/** The semantic hash of a whole document, as its compile gives it; one per document while the virtual schemas stay the same. */
function documentHash(document: WorkflowDocument, input: ComparisonCompileInput, resolve: CompileInput['resolve']): string {
  const known = documentHashes.get(document)
  if (known !== undefined && known.resolve === input.virtualSchemas) return known.hash
  const resolveDocument = documentResolver(document, resolve)
  const hash = semanticHashOf(document, (type) => resolveDocument(type)?.virtual === true)
  documentHashes.set(document, { resolve: input.virtualSchemas, hash })
  return hash
}

/**
 * What the compiles of some parts of a workflow are given: whether the whole workflow has the semantic hash of the last
 * run, which only the whole document tells.
 */
type SameAsRun = () => boolean

function workerCompileContext(input: ComparisonCompileInput, read?: (query: ViewRead) => unknown, sameAsRun?: SameAsRun) {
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
  // A frozen view of a run, or a tab that is running, reads no facts of the last run.
  const lastRun = input.heldFacts ? input.execution : undefined
  const isSameAsRun = sameAsRun ?? (() => lastRun !== undefined && documentHash(document, input, compileResolve) === lastRun.artifact.semanticHash)
  let partOf: Map<string, WorkflowPart> | undefined
  const partFor = (graphId: string, nodeId: string): WorkflowPart | undefined => {
    if (partOf === undefined) {
      partOf = new Map()
      for (const part of workflowPartsWith(document, () => true)) {
        for (const graph of part.graphs) for (const node of graph.nodes) partOf.set(`${graph.id}\u0000${node.id}`, part)
      }
    }
    return partOf.get(`${graphId}\u0000${nodeId}`)
  }
  const compileBase = { document, revision: input.revision, connection: input.connection,
    schemaHash: input.schemaHash, resolve: compileResolve,
    ...(input.listCountChoices === undefined ? {} : { listCountChoices: input.listCountChoices }),
    ...(input.graphFeatures ? { graphFeatures: input.graphFeatures } : {}),
    lookupAnswers: (...args: Parameters<NonNullable<CompileInput['lookupAnswers']>>) => ask('lookup', args) as ReturnType<NonNullable<CompileInput['lookupAnswers']>>,
    fileFacts: (...args: Parameters<NonNullable<CompileInput['fileFacts']>>) => ask('file', args) as ReturnType<NonNullable<CompileInput['fileFacts']>>,
  }
  // The last run's list counts stand in while the workflow is the one that ran, and a producer's counts while its own
  // recipe is the one that ran, which a compile of its wired part without those counts tells, once per part.
  const estimates = new Map<WorkflowPart, ReturnType<typeof lastRunListCounts>>()
  const listCountEstimateOf: NonNullable<CompileInput['listCountEstimateOf']> = (instancePath, node, port) => {
    if (lastRun === undefined) return undefined
    const part = partFor(document.root, instancePath[0] ?? node)
    if (part === undefined) return undefined
    if (!estimates.has(part)) {
      const recipe = compilePart({ ...compileBase, document: documentOfParts(document, [part]), scope: { kind: 'full' }, inputFacts, pickCandidate: () => 0 }, true).recipe
      estimates.set(part, recipe && lastRunListCounts(
        { prompt: recipe.prompt, provenance: recipe.provenance, connection: input.connection, schemaHash: input.schemaHash, snapshot: { lineage: document.lineage } },
        { artifact: lastRun.artifact, ref: { connection: lastRun.connection }, nodes: lastRun.nodes }))
    }
    return estimates.get(part)?.[occurrenceKey({ instancePath, node })]?.[port]
  }
  const fallback = lastRun?.artifact.listCountChoices === undefined || input.connection !== lastRun.connection ||
    lastRun.artifact.connection !== lastRun.connection || lastRun.artifact.snapshot.lineage !== document.lineage ||
    lastRun.artifact.schemaHash !== input.schemaHash || !isSameAsRun() ? undefined : lastRun.artifact.listCountChoices
  const compileInput = { ...compileBase, ...(fallback === undefined ? {} : { listCountFallback: fallback }), listCountEstimateOf }
  // A producer's recipe upstream lies in its own wired part, so its standing against the last run is compiled for that
  // part alone, once per part.
  let askedRun = false
  const comparisons = new Map<WorkflowPart, Pick<CompileArtifact, 'schemaHash' | 'prompt'> | undefined>()
  const runComparison = (execution: NonNullable<ComparisonCompileInput['execution']>, graphId: string, nodeId: string) => {
    askedRun = true
    if (execution.artifact.dinksterGraph && !isSameAsRun()) return undefined
    const part = partFor(graphId, nodeId)
    if (part === undefined) return undefined
    if (comparisons.has(part)) return comparisons.get(part)
    const alone = { ...compileInput, document: documentOfParts(document, [part]), inputFacts: () => undefined }
    const scope = execution.artifact.scope
    let comparison: Pick<CompileArtifact, 'schemaHash' | 'prompt'> | undefined
    if (scope.kind === 'full') {
      // A run of the whole workflow had an output node, so the rest of the workflow is taken to hold one.
      const recipe = compilePart({ ...alone, scope }, true).recipe
      comparison = recipe && { schemaHash: compileInput.schemaHash, prompt: recipe.prompt }
    } else {
      const held = new Set(part.graphs.find((graph) => graph.id === document.root)?.nodes.map((node) => node.id as string) ?? [])
      const targets = scope.targets.filter((target) => held.has(target.instancePath[0] ?? target.node))
      const result = targets.length === 0 ? undefined : compile({ ...alone, scope: { kind: 'partial', targets } })
      comparison = result?.ok ? result.artifact : undefined
    }
    comparisons.set(part, comparison)
    return comparison
  }
  let walker: OccurrenceWalker | undefined
  let held: ReturnType<typeof videoFactsReader> | undefined
  // Each use of a subgraph has its own facts, read in the occurrence compile names.
  const inputFacts: NonNullable<CompileInput['inputFacts']> = (at, nodeId, path) => {
    if (!input.heldFacts) return undefined
    if (!document.graphs[at.graphId]) return undefined
    walker ??= occurrenceWalker(document, base)
    held ??= videoFactsReader(walker, compileInput.fileFacts)
    const chosen = held(at, nodeId, path)
    if (chosen && !chosen.pending?.length) return chosen
    const execution = input.execution
    if (!execution || execution.connection !== input.connection ||
      execution.artifact.snapshot.lineage !== document.lineage) return chosen
    const source = walker.sourceOf({ ...at, endpoint: { node: asNodeId(nodeId), tap: asPortId(path) } })
    if (source?.kind !== 'producer') return chosen
    const comparison = runComparison(execution, source.graphId ?? at.graphId, source.node)
    if (comparison === undefined) return chosen
    const ids = occurrencesForView({ instancePath: source.instancePath ?? at.instancePath, runtimeIds: new Set(execution.runtimeIds),
      toSource: execution.artifact.provenance.toSource }).own.get(asNodeId(source.node)) ?? []
    const runtimeId = ids.length === 1 ? ids[0] : undefined
    if (!runtimeId || liveExactnessFor(comparison, execution.artifact)?.(runtimeId) !== true) return chosen
    const descriptor = execution.outputs[runtimeId]?.[execution.artifact.provenance.outputAliases?.[runtimeId]?.[source.output] ?? source.output]
    const picture = pictureDescriptorFacts(descriptor)
    if (picture) return picture
    if (typeof descriptor !== 'object' || descriptor === null || Array.isArray(descriptor)) return chosen
    const value = descriptor as Record<string, unknown>
    if (value['typeId'] !== 'VIDEO' || typeof value['meta'] !== 'object' || value['meta'] === null || Array.isArray(value['meta'])) return chosen
    const { frameCount, frameCountKind: _kind, ...numeric } = videoTiming(value['meta'] as Record<string, unknown>)
    return { ...numeric, ...(frameCount === undefined ? {} : { frames: frameCount }) }
  }
  return { document, base, compileInput, inputFacts, askedRun: () => askedRun }
}

/**
 * Whether the whole workflow has the last run's semantic hash, before and after an edit, for the compiles of the parts
 * that differ, which cannot tell from their part alone. When it changes, the facts the last run gives stop or start for
 * every part that asks for them.
 */
function sameAsRunBothSides(input: ComparisonCompileInput, before: WorkflowDocument, beforeHash?: string): { readonly was?: SameAsRun; readonly now?: SameAsRun; readonly changes: boolean } {
  const ran = input.execution?.artifact
  if (!input.heldFacts || ran === undefined || (ran.dinksterGraph === undefined && ran.listCountChoices === undefined)) return { changes: false }
  const { compileInput } = workerCompileContext(input)
  const now = documentHash(input.document, input, compileInput.resolve) === ran.semanticHash
  const was = (beforeHash ?? documentHash(before, input, compileInput.resolve)) === ran.semanticHash
  return { was: () => was, now: () => now, changes: now !== was }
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

/**
 * Whether the problems {@link isAvailabilityProblem} names are the same for `input.document` as for `before`, found by
 * compiling only the wired parts that differ between the two. The compile of a whole workflow reads a part through how
 * far the part's compile gets, whether it holds an output node and its problems, and tells a part only whether another
 * part holds an output node; so while the parts that differ say the same in both documents, with and without an output
 * node elsewhere, the whole says the same. False means not known to be the same: compile the whole workflow.
 */
export function availabilityStands(input: ComparisonCompileInput, before: WorkflowDocument, read?: (query: ViewRead) => unknown): boolean {
  const after = input.document
  const sides = changedSides(before, after)
  if (sides === 'same') return true
  if (sides === undefined) return false
  // Whether any part outside the changed ones asks for the last run's facts is not known here.
  const run = sameAsRunBothSides(input, before)
  if (run.changes) return false
  const { was, now } = sides
  const summaryOf = (side: typeof was, outputsElsewhere: boolean) => {
    const { compileInput, inputFacts } = workerCompileContext({ ...input, document: documentOfParts(side.document, side.parts) }, read,
      side === was ? run.was : run.now)
    const summary = compilePart({ ...compileInput, scope: { kind: 'full' }, inputFacts, pickCandidate: () => 0 }, outputsElsewhere)
    return { stage: summary.stage, hasOutputs: summary.hasOutputs, problems: summary.diagnostics.filter(isAvailabilityProblem) }
  }
  // The whole compile lists problems in the order of its nodes, so a part with problems must keep its nodes in order.
  const sameNodeOrder = (): boolean => Object.values(after.graphs).every((graph) => {
    const old = before.graphs[graph.id]
    return old === undefined || old.nodes === graph.nodes || Object.keys(old.nodes).join('\u0000') === Object.keys(graph.nodes).join('\u0000')
  }) && Object.keys(before.graphs).join('\u0000') === Object.keys(after.graphs).join('\u0000')
  for (const outputsElsewhere of [false, true]) {
    const old = summaryOf(was, outputsElsewhere), fresh = summaryOf(now, outputsElsewhere)
    if (old.stage !== fresh.stage || old.hasOutputs !== fresh.hasOutputs || canonicalJson(old.problems) !== canonicalJson(fresh.problems)) return false
    if (fresh.problems.length > 0 && !sameNodeOrder()) return false
    // Parts with an output node of their own compile the same whatever the rest holds.
    if (fresh.hasOutputs && (fresh.stage === 'checked' || fresh.stage === 'graph' || fresh.stage === 'done')) break
  }
  if (comparing) {
    const answer = (document: WorkflowDocument): string => {
      const result = uncounted(() => comparisonCompile({ ...input, document }, read))
      return canonicalJson(result.ok ? [] : result.diagnostics.filter(isAvailabilityProblem))
    }
    if (answer(before) !== answer(after)) throw new Error('The problems of nodes that cannot run differ where the parts an edit changed compiled the same')
  }
  return true
}

/** The wired parts of one version of a workflow that hold what an edit changed. */
interface ChangedSide {
  readonly document: WorkflowDocument
  readonly parts: readonly WorkflowPart[]
}

/**
 * The wired parts that differ between two versions of a workflow, on each side, when only their graphs differ and the
 * same rest of the workflow holds the other parts; 'same' when the graphs are the same.
 */
function changedSides(before: WorkflowDocument, after: WorkflowDocument): { readonly was: ChangedSide; readonly now: ChangedSide } | 'same' | undefined {
  const keys = new Set([...Object.keys(before), ...Object.keys(after)]) as Set<keyof WorkflowDocument>
  for (const key of keys) if (key !== 'graphs' && key !== 'view' && before[key] !== after[key]) return undefined
  if (before.graphs === after.graphs) return 'same'
  const forward = changedWorkflowParts(before.graphs, after.graphs)
  const backward = changedWorkflowParts(after.graphs, before.graphs)
  const differs = (def: { readonly id: string }, node: { readonly id: string }): boolean => forward.has(def.id, node.id) || backward.has(def.id, node.id)
  const sides = [before, after].map((document) => {
    const parts = workflowPartsWith(document, differs)
    const held = parts.reduce((count, part) => count + part.graphs.reduce((nodes, graph) => nodes + graph.nodes.length, 0), 0)
    const all = Object.values(document.graphs).reduce((count, graph) => count + Object.keys(graph.nodes).length, 0)
    return { document, parts, held, all }
  })
  const [was, now] = sides as [typeof sides[number], typeof sides[number]]
  // The parts that differ must leave the same rest on both sides, and a rest at all.
  if (now.held === now.all || was.held === was.all || now.all - now.held !== was.all - was.held) return undefined
  return { was, now }
}

/** A live compile as a worker sends it: the page adds the document it was compiled from. */
export type SentLiveRecipe = { readonly ok: true; readonly artifact: Omit<LiveRecipe, 'snapshot' | 'revision'> } | Extract<CompileResult, { readonly ok: false }>
/** A comparison compile, with a signature of everything outside the input that its answers read. */
export type LiveRecipeInput = ComparisonCompileInput & { readonly signature: string }

/** A live compile and what it was compiled from, kept to patch after the next edit. */
export interface KeptLiveRecipe {
  readonly input: LiveRecipeInput
  readonly result: SentLiveRecipe
  /** How many output nodes the workflow holds. */
  readonly outputNodes: number
  /** Whether a node's compile asked for facts the last run gives. */
  readonly asksLastRun: boolean
}

/**
 * The compile of the current document as its readers see it. After an edit, `kept` is patched by compiling only the
 * wired parts that differ on each side. Nothing is wired from one part to another, so a part puts the same recipe in
 * the compile of the whole workflow as it does compiled alone, told whether the rest holds an output node.
 */
export function liveRecipe(input: LiveRecipeInput, kept: KeptLiveRecipe | undefined, read?: (query: ViewRead) => unknown): KeptLiveRecipe {
  const patched = kept === undefined ? undefined : patchedLiveRecipe(input, kept, read)
  if (patched !== undefined && comparing) {
    const whole = uncounted(() => wholeLiveRecipe(input, read))
    if (whole.outputNodes !== patched.outputNodes || liveRecipeJson(whole.result) !== liveRecipeJson(patched.result)) {
      throw new Error('A live compile patched where an edit changed the workflow differs from the compile of the whole workflow')
    }
  }
  return patched ?? wholeLiveRecipe(input, read)
}

/** A live compile as its readers compare it: the order of the controls a run advances is not read. */
function liveRecipeJson(result: SentLiveRecipe): string {
  if (!result.ok) return canonicalJson(result.diagnostics as unknown as Json)
  const { provenance, ...rest } = result.artifact
  const controllerInputs = (provenance.controllerInputs ?? []).map((input) => canonicalJson(input as unknown as Json)).sort()
  return canonicalJson({ ...rest, provenance: { ...provenance, controllerInputs } } as unknown as Json)
}

function partCompileOf(input: LiveRecipeInput, document: WorkflowDocument, outputsElsewhere: boolean, read?: (query: ViewRead) => unknown, sameAsRun?: SameAsRun) {
  const { compileInput, inputFacts, askedRun } = workerCompileContext({ ...input, document }, read, sameAsRun)
  const summary = compilePart({ ...compileInput, scope: { kind: 'full' }, inputFacts, pickCandidate: () => 0 }, outputsElsewhere)
  return { summary, compileInput, askedRun: askedRun() }
}

function wholeLiveRecipe(input: LiveRecipeInput, read?: (query: ViewRead) => unknown): KeptLiveRecipe {
  const { summary, compileInput, askedRun } = partCompileOf(input, input.document, false, read)
  const recipe = summary.recipe
  if (recipe === undefined) return { input, result: { ok: false, diagnostics: summary.diagnostics }, outputNodes: 0, asksLastRun: askedRun }
  return { input, result: liveRecipeResult(input, compileInput.resolve, recipe), outputNodes: recipe.outputNodes, asksLastRun: askedRun }
}

function liveRecipeResult(input: LiveRecipeInput, resolve: CompileInput['resolve'], recipe: Pick<PartRecipe, 'prompt' | 'provenance' | 'listCountChoices'>): SentLiveRecipe {
  return {
    ok: true,
    artifact: {
      prompt: recipe.prompt,
      provenance: recipe.provenance,
      ...(Object.keys(recipe.listCountChoices).length > 0 ? { listCountChoices: recipe.listCountChoices } : {}),
      connection: input.connection,
      schemaHash: input.schemaHash,
      semanticHash: documentHash(input.document, input, resolve),
    },
  }
}

function patchedLiveRecipe(input: LiveRecipeInput, kept: KeptLiveRecipe, read?: (query: ViewRead) => unknown): KeptLiveRecipe | undefined {
  if (!kept.result.ok) return undefined
  const keys = new Set([...Object.keys(input), ...Object.keys(kept.input)]) as Set<keyof LiveRecipeInput>
  for (const key of keys) if (key !== 'document' && key !== 'revision' && input[key] !== kept.input[key]) return undefined
  const sides = changedSides(kept.input.document, input.document)
  if (sides === 'same') return { ...kept, input }
  if (sides === undefined) return undefined
  const run = sameAsRunBothSides(input, kept.input.document, kept.result.artifact.semanticHash)
  // The last run's list counts stand in for every part while the workflow is the one that ran.
  if (run.changes && (kept.asksLastRun || input.execution?.artifact.listCountChoices !== undefined)) return undefined
  // A part without an output node puts nothing in the whole compile while the rest holds one, and everything while
  // nothing does; the count of output nodes outside the changed parts tells which.
  const compiled = (side: ChangedSide, outputsElsewhere: boolean) =>
    partCompileOf(input, documentOfParts(side.document, side.parts), outputsElsewhere, read, side === sides.was ? run.was : run.now)
  const was = compiled(sides.was, kept.outputNodes > 0)
  if (was.summary.recipe === undefined) return undefined
  const rest = kept.outputNodes - was.summary.recipe.outputNodes
  const now = compiled(sides.now, rest > 0)
  if (now.summary.recipe === undefined) return undefined
  const outputNodes = rest + now.summary.recipe.outputNodes
  if ((outputNodes > 0) !== (kept.outputNodes > 0)) return undefined
  const old = was.summary.recipe, fresh = now.summary.recipe, artifact = kept.result.artifact
  const merged = <T>(all: Readonly<Record<string, T>> | undefined, gone: Readonly<Record<string, T>> | undefined, added: Readonly<Record<string, T>> | undefined): Record<string, T> => {
    const out = { ...all }
    for (const key of Object.keys(gone ?? {})) delete out[key]
    return Object.assign(out, added)
  }
  const optional = <K extends string, T>(key: K, value: Readonly<Record<string, T>>): { [k in K]?: Readonly<Record<string, T>> } =>
    (Object.keys(value).length > 0 ? { [key]: value } : {}) as { [k in K]?: Readonly<Record<string, T>> }
  const goneControls = new Set((old.provenance.controllerInputs ?? []).map((control) => canonicalJson(control as unknown as Json)))
  const controllerInputs = [
    ...(artifact.provenance.controllerInputs ?? []).filter((control) => !goneControls.has(canonicalJson(control as unknown as Json))),
    ...(fresh.provenance.controllerInputs ?? []),
  ]
  const provenance: Provenance = {
    toSource: merged(artifact.provenance.toSource, old.provenance.toSource, fresh.provenance.toSource),
    fromSource: merged(artifact.provenance.fromSource, old.provenance.fromSource, fresh.provenance.fromSource),
    inputSources: merged(artifact.provenance.inputSources, old.provenance.inputSources, fresh.provenance.inputSources),
    ...optional('outputAliases', merged(artifact.provenance.outputAliases, old.provenance.outputAliases, fresh.provenance.outputAliases)),
    ...optional('dynamicPromptInputs', merged(artifact.provenance.dynamicPromptInputs, old.provenance.dynamicPromptInputs, fresh.provenance.dynamicPromptInputs)),
    ...(controllerInputs.length > 0 ? { controllerInputs } : {}),
  }
  const recipe = {
    prompt: merged(artifact.prompt, old.prompt, fresh.prompt),
    provenance,
    listCountChoices: merged(artifact.listCountChoices, old.listCountChoices, fresh.listCountChoices),
  }
  return { input, result: liveRecipeResult(input, now.compileInput.resolve, recipe), outputNodes, asksLastRun: kept.asksLastRun || now.askedRun }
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
    const diagnostics: Diagnostic[] = []
    const closure = scopeClosure({ ...compileInput, scope: candidate, inputFacts }, diagnostics)
    if (closure) {
      // Hover paints the same closure that enabled the button. Only the outer
      // instance and root reroutes are visible on the selection's surface.
      const nodes = new Set<string>()
      for (const key of closure.included) {
        const occurrence = parseOccurrenceKey(key)
        nodes.add(occurrence.instancePath[0] ?? occurrence.node)
      }
      const highlight = { nodes, reroutes: closure.structural.get(document.root)?.reroutes ?? new Set<string>() }
      return { scope: candidate, cyclic: closureContainsCycle(closure.included), highlight }
    }
    const diagnostic = diagnostics.find((entry) => entry.severity === 'error')
    if (diagnostic?.code === 'compile.scope.missingTarget' || diagnostic?.code === 'compile.scope.inactiveAncestor') return undefined
    const message = diagnostic && compilerProblemMessage(diagnostic, document, { resolve })
    if (!message) return undefined
    const occurrence = diagnostic.anchor?.occurrence
    const target = occurrence && resolveNodeOccurrence(document, occurrence)
    const node = target && document.graphs[target.graphId]?.nodes[target.nodeId]
    const schema = node && resolve(node.type)
    const port = diagnostic.anchor?.port
    const row = schema && port && [...inputsOf(schema), ...outputsOf(schema)].find((row) => row.id === port.port)
    const names = [node?.title || schema?.displayName, row?.displayName].filter(Boolean)
    return { reason: `${names.length > 0 ? `${names.join(' / ')}: ` : ''}${messagePlainText(message)}` }
  }
  const inspectedUpTo = inspect(scope(analysis.first))
  const inspectedBetween = inspect(analysis.contiguous ? scope(analysis.sinks) : undefined)
  const inspectedFromOnwards = inspect(scope(outputIds, true))
  const upToReason = analysis.first.length === 0 || selectedCycle ? t('canvas.hover.scope.selectionCycle')
    : upToRootCycle || inspectedUpTo?.cyclic ? t('canvas.hover.scope.upstreamCycle')
      : inspectedUpTo?.reason ?? (!inspectedUpTo ? t('canvas.hover.scope.noTargets') : undefined)
  const fromOnwardsReason = outputIds.length === 0 ? t('canvas.hover.scope.noOutput')
    : outputRootCycle || inspectedFromOnwards?.cyclic ? t('canvas.hover.scope.downstreamCycle')
      : inspectedFromOnwards?.reason ?? (!inspectedFromOnwards ? t('canvas.hover.scope.noTargets') : undefined)
  const betweenReason = selectedCycle ? t('canvas.hover.scope.rangeCycle')
    : !analysis.contiguous ? t('canvas.hover.scope.contiguous')
      : inspectedBetween?.reason ?? (!inspectedBetween ? t('canvas.hover.scope.noTargets')
        : inspectedBetween.cyclic ? t('canvas.hover.scope.rangeCycle') : undefined)
  return { analysis,
    ...(upToReason === undefined && inspectedUpTo ? { upTo: inspectedUpTo.scope, upToHighlight: inspectedUpTo.highlight } : {}),
    ...(betweenReason === undefined && inspectedBetween ? { between: inspectedBetween.scope, betweenHighlight: inspectedBetween.highlight } : {}),
    ...(fromOnwardsReason === undefined && inspectedFromOnwards ? { fromOnwards: inspectedFromOnwards.scope, fromOnwardsHighlight: inspectedFromOnwards.highlight } : {}),
    ...(upToReason ? { upToReason } : {}), ...(betweenReason ? { betweenReason } : {}),
    ...(fromOnwardsReason ? { fromOnwardsReason } : {}),
  }
}
