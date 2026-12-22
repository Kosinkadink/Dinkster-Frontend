/**
 * Companion display derivation: turns the document's companion SOURCES
 * (link/net-driven widget inputs, from core's occurrence walker) into the
 * renderer's display map by resolving producer sources against the tab's
 * BOUND execution's inline output summaries.
 *
 * Provenance rules (architecture: resolved-value display):
 * - literal sources from a current evaluation are exact; values retained
 *   while their own source evaluation is pending are stale;
 * - producer values on a FROZEN tab are exact - the frozen document IS the
 *   execution's snapshot, so the run's values are the document's values;
 * - producer values on a LIVE tab are exact only when upstream-recipe
 *   provenance PROVES them current (liveExactnessFor: the producer's
 *   transitive input closure compares identical between a fresh compile of
 *   the live document and the run's artifact, under equal schema hashes);
 *   every occurrence
 *   contributing the value must pass. Anything unprovable stays
 *   conservatively stale - a previous execution's value must never silently
 *   present itself as current;
 * - producer lookup goes through the view's OCCURRENCE mapping (`
 *   runtimeIdsOf`, core/occurrences.ts): the caller resolves each document
 *   node to the runtime ids it owns in the CURRENT view, so nested views
 *   read the navigated instance's values - never a bare inner id that
 *   happens to collide with an unrelated root runtime id. No resolver
 *   (unknown instance path) = abstain. When a node maps to SEVERAL runtime
 *   occurrences (region iterations), the value displays only if every
 *   occurrence that recorded one agrees - an ambiguous multi-iteration
 *   scalar must never present one arbitrary iteration as exact. Literals
 *   are graph-local facts and resolve at any depth.
 *
 * Pure derivation, never stored: the dormant node.values underneath are
 * untouched by construction (this module only reads).
 */

import type { CompanionDisplay, CompanionMap } from '@dinkster/canvas'
import type { DisplayCompanionSnapshot } from './display-companion-sources.js'
import { sameExecutionDocument } from './workflow-view-worker.js'
import {
  combineListCountFacts,
  compile,
  deliveredProducerValue,
  parseListTypeId,
  upstreamRecipesEqual,
  type CompileInput,
  type CompanionSourceMap,
  type CompileArtifact,
  type CompileResult,
  type GraphDef,
  type Json,
  type MirrorEstimateMap,
  type NodeSchema,
  type NodeProgress,
  type OccurrenceListCountEstimate,
} from '@dinkster/core'

/**
 * Exactness oracle for producer values on a LIVE tab: given a fresh compile
 * of the live document and the bound run's artifact, returns a predicate
 * telling whether a runtime node's recorded value is provably what the next
 * run would compute. Undefined = nothing provable (caller shows stale).
 *
 * Gates before any structural comparison (each one is a soundness
 * requirement, not an optimization):
 * - both artifacts present: a foreign/reconciled run has no recorded prompt
 *   to compare against, and an uncompilable document proves nothing;
 * - equal schemaHash: identical recipes under different registries can
 *   compute different values (node behavior lives in the schema).
 *
 * Past the gates, exactness is upstreamRecipesEqual in prompt space: the
 * engine's cache keys are content-derived over the lowered recipe, so an
 * identical upstream recipe IS the guarantee the engine would serve the
 * same value.
 */
export function liveExactnessFor(
  live: Pick<CompileArtifact, 'schemaHash' | 'prompt'> | undefined,
  ran: Pick<CompileArtifact, 'schemaHash' | 'prompt'> | undefined,
): ((runtimeId: string) => boolean) | undefined {
  const standing = recipeStandingFor(live, ran)
  return standing && ((runtimeId) => standing(runtimeId) === 'same')
}

/**
 * What the readers of a compile of the current document use: each runtime node's recipe and where it came from, and
 * what tells two compiles apart. Nothing else of the artifact is read, so these can be kept per wired part.
 */
export type LiveRecipe = Pick<CompileArtifact, 'prompt' | 'provenance' | 'listCountChoices' | 'snapshot' | 'revision' | 'connection' | 'schemaHash' | 'semanticHash'>
/** A compile of the current document as its readers see it. */
export type LiveRecipeResult = { readonly ok: true; readonly artifact: LiveRecipe } | Extract<CompileResult, { readonly ok: false }>

/** Whether a runtime node's upstream recipe in a past run equals the current one. */
export type RecipeStanding = 'same' | 'changed' | 'unknown'

/**
 * The comparison behind liveExactnessFor, telling a recipe that differs from
 * one that is the same. Undefined under the same whole-artifact gates.
 * `ignored` leaves literal inputs out of the comparison (upstreamRecipesEqual).
 */
export function recipeStandingFor(
  live: Pick<CompileArtifact, 'schemaHash' | 'prompt'> | undefined,
  ran: Pick<CompileArtifact, 'schemaHash' | 'prompt'> | undefined,
  ignored?: (runtimeId: string, input: string) => boolean,
): ((runtimeId: string) => RecipeStanding) | undefined {
  if (!live || !ran) return undefined
  if (live.schemaHash !== ran.schemaHash) return undefined
  return (runtimeId) => upstreamRecipesEqual(live.prompt, ran.prompt, runtimeId, ignored) ? 'same' : 'changed'
}

export interface CompanionDerivation {
  /** Driven inputs (node id -> port id -> source); read-only widget guard. */
  readonly sources: CompanionSourceMap
  /** node id -> valueKey -> display, ready for renderer.setCompanions. */
  readonly companions: CompanionMap
}

export interface RecordedProducerDisplayArgs {
  /** Bound execution's per-node progress (runtime node id keyed); undefined = no execution. */
  readonly execNodes?: Readonly<Record<string, NodeProgress>> | undefined
  /** Frozen tab: the document is the execution's snapshot (values exact). */
  readonly frozen: boolean
  /**
   * Runtime ids a document node of the CURRENT view owns (occurrence
   * mapping). Undefined = the view's instance path is unknown: producer
   * lookups abstain entirely.
   */
  readonly runtimeIdsOf?: ((nodeId: string, instancePath?: readonly string[]) => readonly string[]) | undefined
  /**
   * Live-tab exactness oracle (liveExactnessFor): a producer value shows
   * exact (not stale) only when EVERY occurrence that recorded it passes.
   * Undefined or any failing occurrence = stale. Ignored when frozen.
   */
  readonly exactProducer?: ((runtimeId: string) => boolean) | undefined
  /** Runtime occurrences copied from an older, recipe-proven execution. */
  readonly retainedRuntimeIds?: ReadonlySet<string> | undefined
  /** Backend output ids for occurrence outputs whose native region state id differs. */
  readonly outputAliases?: Readonly<Record<string, Readonly<Record<string, string>>>> | undefined
}

/**
 * Resolve one execution-recorded output without weakening its provenance.
 * Propagation sets requireComplete so a partially reported multi-occurrence
 * output cannot seed one document-level estimate.
 */
export function recordedProducerDisplay(
  args: RecordedProducerDisplayArgs,
  nodeId: string,
  outputId: string,
  requireComplete = false,
  instancePath?: readonly string[],
): CompanionDisplay | undefined {
  if (args.runtimeIdsOf === undefined) return undefined
  const runtimeIds = args.runtimeIdsOf(nodeId, instancePath)
  const recorded = new Map<string, Json>()
  const contributors: string[] = []
  for (const runtimeId of runtimeIds) {
    const aliasedOutput = args.outputAliases?.[runtimeId]?.[outputId] ?? outputId
    const inline = args.execNodes?.[runtimeId]?.outputs?.[aliasedOutput]?.value
    if (inline === undefined) continue
    recorded.set(JSON.stringify(inline), inline)
    contributors.push(runtimeId)
  }
  if (recorded.size !== 1 || (requireComplete && contributors.length !== runtimeIds.length)) return undefined
  const value = [...recorded.values()][0]!
  const retained = contributors.some((runtimeId) => args.retainedRuntimeIds?.has(runtimeId) === true)
  const current = contributors.every((runtimeId) =>
    args.frozen ||
    args.retainedRuntimeIds?.has(runtimeId) === true ||
    args.exactProducer?.(runtimeId) === true)
  if (!current) return { value, stale: true }
  return retained
    ? { value, state: 'cached' }
    : { value }
}

export function deriveCompanions(args: RecordedProducerDisplayArgs & {
  /** The walker's sources for the shown occurrence, from displayCompanionSources. */
  readonly sourceSnapshot: DisplayCompanionSnapshot
  /** The shown occurrence; a producer of another one has no estimate here. */
  readonly instancePath: readonly string[] | undefined
  /**
   * Mirror-computed output estimates (deriveMirrorEstimates). A producer
   * value that is not proven current displays its estimate instead: the
   * estimate reflects what the NEXT run would compute, while an unproven
   * recorded value belongs to a previous one. Authoritative values (frozen,
   * exact, retained) always win. Ignored when frozen.
   */
  readonly estimates?: MirrorEstimateMap | undefined
}): CompanionDerivation {
  const sources = args.sourceSnapshot.sources
  const companions: Record<string, Record<string, CompanionDisplay>> = {}
  for (const [nodeId, ports] of sources) {
    for (const [portId, source] of ports) {
      let display: CompanionDisplay | undefined
      if (source.kind === 'literal') {
        display = { value: source.value }
      } else {
        const estimate = args.frozen || (source.instancePath !== undefined && JSON.stringify(source.instancePath) !== JSON.stringify(args.instancePath ?? []))
          ? undefined
          : args.estimates?.get(source.node)?.outputs[source.output]
        display = recordedProducerDisplay(args, source.node, source.output, false, source.instancePath)
        if (display?.stale === true && estimate !== undefined) {
          display = { value: estimate, state: 'estimate' }
        }
        // No usable recorded value (no execution, no mapping, ambiguity):
        // the mirror estimate is the only current information.
        if (display === undefined && estimate !== undefined) {
          display = { value: estimate, state: 'estimate' }
        }
        if (display && source.conversions && typeof display.value === 'number') {
          const value = deliveredProducerValue(source, display.value)
          display = value === undefined ? undefined : { ...display, value }
        }
      }
      const pending = args.sourceSnapshot.pending
      if (display) (companions[nodeId] ??= {})[portId] = (typeof pending === 'boolean' ? pending : pending(nodeId, portId))
        ? { value: display.value, stale: true }
        : display
    }
  }
  return { sources, companions }
}

/** Pruned producers have no summaries; their decisions need an unchanged execution document. */
export function lastRunListCountChoices(
  live: LiveRecipe | undefined,
  execution: { readonly artifact?: CompileArtifact | undefined; readonly ref: { readonly connection: string } } | undefined,
): CompileArtifact['listCountChoices'] {
  const ran = execution?.artifact
  if (live === undefined || ran === undefined || execution === undefined ||
      live.connection !== execution.ref.connection || ran.connection !== execution.ref.connection ||
      live.snapshot.lineage !== ran.snapshot.lineage || live.schemaHash !== ran.schemaHash ||
      live.semanticHash !== ran.semanticHash) return undefined
  return ran.listCountChoices
}

/** Held output summaries remain estimates, and only for an unchanged producer recipe. */
export function lastRunListCounts(
  live: (Pick<LiveRecipe, 'prompt' | 'provenance' | 'connection' | 'schemaHash'> & { readonly snapshot: Pick<LiveRecipe['snapshot'], 'lineage'> }) | undefined,
  execution: { readonly artifact?: CompileArtifact | undefined; readonly ref: { readonly connection: string }; readonly nodes: Readonly<Record<string, NodeProgress>> } | undefined,
): Readonly<Record<string, Readonly<Record<string, NonNullable<ReturnType<OccurrenceListCountEstimate>>>>>> | undefined {
  const ran = execution?.artifact
  if (live === undefined || ran === undefined || execution === undefined ||
      live.connection !== execution.ref.connection || ran.connection !== execution.ref.connection ||
      live.snapshot.lineage !== ran.snapshot.lineage) return undefined
  const current = liveExactnessFor(live, ran)
  if (current === undefined) return undefined
  const result: Record<string, Record<string, NonNullable<ReturnType<OccurrenceListCountEstimate>>>> = {}
  for (const [key, ids] of Object.entries(ran.provenance.fromSource)) {
    const ports = new Set(ids.flatMap((id) => {
      const aliases = Object.entries(ran.provenance.outputAliases?.[id] ?? {})
      return [...aliases.map(([port]) => port), ...Object.keys(execution.nodes[id]?.outputs ?? {})
        .filter((output) => !aliases.some(([, runtime]) => runtime === output))]
    }))
    for (const port of ports) {
      const fact = combineListCountFacts(ids.map((id) => {
        const progress = execution.nodes[id]
        if (progress?.state !== 'done' && progress?.state !== 'cached') return undefined
        const output = ran.provenance.outputAliases?.[id]?.[port] ?? port
        const summary = progress.outputs?.[output]
        const count = summary?.length
        return summary === undefined || parseListTypeId(summary.typeId) === undefined || count === undefined ||
            !Number.isSafeInteger(count) || count < 0 ? undefined
          : { kind: 'estimate', count, sources: ['last-run'] }
      }))
      if (fact?.kind !== 'estimate') continue
      // Compare upstream recipes once per source, only when a list count exists.
      if (result[key] === undefined && !ids.every((id) => current(id) && live.provenance.fromSource[key]?.includes(id))) break
      (result[key] ??= {})[port] = fact
    }
  }
  return result
}

export interface CachedLiveRecipeCandidate<TRegistry, TExecution> {
  readonly document: CompileInput['document']
  readonly connection: string
  readonly registry: TRegistry
  readonly extensions: number
  readonly facts: number
  readonly execution: TExecution
  readonly result: LiveRecipeResult
}

/** Reuse an unchanged run artifact or off-thread liveRecipe compile before compiling synchronously on the main thread. */
export function resolveLiveRecipeForEstimates<TRegistry, TExecution extends { readonly artifact?: CompileArtifact | undefined } | undefined>(
  input: CompileInput,
  registry: TRegistry,
  schemaHash: string,
  execution: TExecution,
  extensions: number,
  facts: number,
  cachedEntries: readonly (CachedLiveRecipeCandidate<TRegistry, TExecution> | undefined)[],
): LiveRecipe | undefined {
  const ran = execution?.artifact
  if (
    ran !== undefined &&
    ran.scope.kind === 'full' &&
    ran.connection === input.connection &&
    ran.schemaHash === schemaHash &&
    sameExecutionDocument(ran.snapshot, input.document)
  ) {
    return ran
  }
  for (const cached of cachedEntries) {
    if (
      cached &&
      cached.connection === input.connection &&
      cached.registry === registry &&
      cached.extensions === extensions &&
      cached.facts === facts &&
      cached.execution === execution &&
      sameExecutionDocument(cached.document, input.document)
    ) {
      return cached.result.ok ? cached.result.artifact : undefined
    }
  }
  const comparison = compile({ ...input, pickCandidate: () => 0 })
  return comparison.ok ? comparison.artifact : undefined
}
