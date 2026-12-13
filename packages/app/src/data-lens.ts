/**
 * Results lens: an alternate canvas VIEW that shows what the bound execution
 * did to each node - one mark in the header for how it ran, and on each
 * output pin's line the value when there is one worth reading - so the
 * whole graph is interrogable at a glance without cluttering the default
 * view. Presentation only, by contract:
 *
 * - pure derivation over state the app already holds (execution progress,
 *   occurrence mapping, exactness oracle); never stored, never document
 *   state, and switching lenses changes zero semantics;
 * - layout is untouched - nodes keep size/position so spatial memory
 *   survives lens switches (the renderer draws the results over the body);
 * - the same honesty rules as companion values apply verbatim: inline
 *   scalars display exact only when the exactness oracle proves every
 *   contributing occurrence current (frozen tabs are exact by identity),
 *   multi-occurrence disagreement says 'varies' rather than presenting one
 *   arbitrary iteration, and an unknown instance path abstains (nothing
 *   shown) rather than guessing attribution;
 * - subgraph instance nodes get results only when the run records their
 *   own region outputs; inner-node values stay inside the subgraph.
 */

import { companionText, type DataPanelMap, type DesignTokens, type NodeBadge, type DataPanelRow, type PinLayout, type SceneNode } from '@dinkster/canvas'
import { t, type NodeOutputSummary, type NodeProgress, type NodeRunState } from '@dinkster/core'

/** Registered canvas lens ids. 'standard' is the default editing view. */
export type CanvasLens = 'standard' | 'data' | 'exposure'

export interface DataLensContext {
  readonly execNodes?: Readonly<Record<string, NodeProgress>> | undefined
  readonly runtimeIdsOf?: ((nodeId: string) => readonly string[]) | undefined
  readonly frozen: boolean
  readonly exactProducer?: ((runtimeId: string) => boolean) | undefined
}

type OutputPinLabel = Pick<PinLayout, 'portId' | 'direction' | 'label' | 'widgetTap'>

interface RecordedInlineOutput {
  readonly id: string
  readonly value: NonNullable<NodeOutputSummary['value']>
  readonly isText: boolean
  readonly stale: boolean
}

interface RecordedOutputProjection {
  readonly rows: readonly DataPanelRow[]
  readonly inline: readonly RecordedInlineOutput[]
  /** Number of STRING output ids with inline strings, agreed or not. */
  readonly stringOutputCount: number
}

const entriesForNode = (
  nodeId: string,
  context: DataLensContext,
): readonly (readonly [string, NodeProgress])[] | undefined => {
  if (context.runtimeIdsOf === undefined) return undefined
  const entries: (readonly [string, NodeProgress])[] = []
  for (const runtimeId of context.runtimeIdsOf(nodeId)) {
    const progress = context.execNodes?.[runtimeId]
    if (progress) entries.push([runtimeId, progress])
  }
  return entries
}

/**
 * The recorded-output projection shared by the Results lens and Standard-view
 * text results. Keeping agreement and exactness here prevents the automatic
 * result surface from inventing a second interpretation of execution data.
 */
const projectRecordedOutputs = (
  entries: readonly (readonly [string, NodeProgress])[],
  context: Pick<DataLensContext, 'frozen' | 'exactProducer'>,
  selectedOutputIds?: readonly string[],
  pins: readonly OutputPinLabel[] = [],
): RecordedOutputProjection => {
  const rows: DataPanelRow[] = []
  const inline: RecordedInlineOutput[] = []
  let stringOutputCount = 0
  const outputIds: string[] = []
  for (const [, progress] of entries) {
    for (const outputId of [...Object.keys(progress.outputs ?? {}), ...(progress.unmadeOutputs ?? [])]) {
      if (selectedOutputIds !== undefined && !selectedOutputIds.includes(outputId)) continue
      if (!outputIds.includes(outputId)) outputIds.push(outputId)
    }
  }
  for (const outputId of outputIds) {
    // A row names its output as the node's pin does; the stored id is the fallback for an output with no pin.
    const label = pins.find((pin) => pin.direction === 'out' && pin.widgetTap !== true && pin.portId === outputId)?.label ?? outputId
    const unmade = entries.filter(([, progress]) => progress.unmadeOutputs?.includes(outputId))
    if (unmade.length > 0) {
      // An output no occurrence made has nothing to read.
      if (unmade.length < entries.length) rows.push({ label, port: outputId, text: t('canvas.results.varies'), tone: 'muted' })
      continue
    }
    const recorded = entries.filter(([, progress]) => progress.outputs?.[outputId] !== undefined)
    const summaries = recorded.map(([, progress]) => progress.outputs![outputId]!)
    const values = summaries.map((summary) => summary.value)
    const isText = summaries.length > 0 && summaries.every((summary) => summary.typeId === 'STRING' && typeof summary.value === 'string')
    if (isText) stringOutputCount += 1
    const exact =
      context.frozen ||
      (context.exactProducer !== undefined && recorded.every(([runtimeId]) => context.exactProducer!(runtimeId)))
    if (values.every((value) => value !== undefined)) {
      if (new Set(values.map((value) => JSON.stringify(value))).size === 1) {
        const value = values[0]!
        rows.push({ label, port: outputId, text: companionText(value), tone: exact ? 'value' : 'stale' })
        inline.push({ id: outputId, value, isText, stale: !exact })
      } else {
        rows.push({ label, port: outputId, text: t('canvas.results.varies'), tone: 'muted' })
      }
    } else if (summaries.length > 0 && summaries.every((summary) => summary.length !== undefined)) {
      // A list reads as its count; a model, a conditioning or the like has nothing to read.
      const lengths = new Set(summaries.map((summary) => summary.length))
      rows.push(lengths.size === 1
        ? {
            label, port: outputId,
            text: t('canvas.results.count', { count: summaries[0]!.length!, amount: String(summaries[0]!.length!) }),
            shortText: String(summaries[0]!.length!),
            tone: exact ? 'value' : 'stale',
          }
        : { label, port: outputId, text: t('canvas.results.varies'), tone: 'muted' })
    }
  }
  return { rows, inline, stringOutputCount }
}

export interface RecordedTextOutput {
  readonly text: string
  readonly stale?: true
}

export interface RecordedTextOutputTargets {
  readonly targets: readonly { readonly runtimeId: string; readonly outputId: string }[]
  readonly stale?: true
}

/** Exactly one agreed inline string output, or null when attribution/value is ambiguous. */
export function recordedTextOutputForNode(
  node: Pick<SceneNode, 'id' | 'isSubgraph'>,
  context: DataLensContext,
  selectedOutputIds?: readonly string[],
): RecordedTextOutput | null {
  if (node.isSubgraph) return null
  const entries = entriesForNode(node.id, context)
  if (entries === undefined || entries.length === 0) return null
  const projection = projectRecordedOutputs(entries, context, selectedOutputIds)
  if (projection.stringOutputCount !== 1) return null
  const strings = projection.inline.filter(
    (output): output is RecordedInlineOutput & { readonly value: string } => output.isText && typeof output.value === 'string',
  )
  if (strings.length !== 1) return null
  return strings[0]!.stale ? { text: strings[0]!.value, stale: true } : { text: strings[0]!.value }
}

/**
 * Runtime targets for a single recorded STRING output whose value was omitted
 * from event summaries (above the engine inline cap), or null when inline,
 * absent, or ambiguous across outputs.
 */
export function recordedTextOutputTargetsForNode(
  node: Pick<SceneNode, 'id' | 'isSubgraph'>,
  context: DataLensContext,
  selectedOutputIds?: readonly string[],
): RecordedTextOutputTargets | null {
  if (node.isSubgraph) return null
  const entries = entriesForNode(node.id, context)
  if (entries === undefined || entries.length === 0) return null
  const outputIds: string[] = []
  for (const [, progress] of entries) {
    for (const outputId of [...Object.keys(progress.outputs ?? {}), ...(progress.unmadeOutputs ?? [])]) {
      if (selectedOutputIds !== undefined && !selectedOutputIds.includes(outputId)) continue
      if (!outputIds.includes(outputId)) outputIds.push(outputId)
    }
  }
  const candidates: { readonly outputId: string; readonly recorded: readonly (readonly [string, NodeProgress])[]; readonly nonInline: boolean }[] = []
  for (const outputId of outputIds) {
    if (entries.some(([, progress]) => progress.unmadeOutputs?.includes(outputId))) continue
    const recorded = entries.filter(([, progress]) => progress.outputs?.[outputId] !== undefined)
    if (recorded.length !== entries.length) continue
    const summaries = recorded.map(([, progress]) => progress.outputs![outputId]!)
    if (!summaries.every((summary) => summary.typeId === 'STRING')) continue
    candidates.push({
      outputId,
      recorded,
      nonInline: summaries.some((summary) => typeof summary.value !== 'string'),
    })
  }
  if (candidates.length !== 1 || !candidates[0]!.nonInline) return null
  const { outputId, recorded } = candidates[0]!
  const exact =
    context.frozen ||
    (context.exactProducer !== undefined && recorded.every(([runtimeId]) => context.exactProducer!(runtimeId)))
  const targets = recorded.map(([runtimeId]) => ({ runtimeId, outputId }))
  return exact ? { targets } : { targets, stale: true }
}

/** How a node took part in the last run, as the one mark its header shows. */
export type ResultMark = 'ran' | 'cached' | 'skipped' | 'failed'

export interface NodeResult {
  readonly mark: ResultMark
  /** How many times the node ran in the run; more than one shows as a count beside the mark. */
  readonly runs: number
  /** The mark in words, shown after the title when they fit and always in the mark's tooltip. */
  readonly words: string
}

const markOf: Partial<Record<NodeRunState, ResultMark>> = { done: 'ran', cached: 'cached', skipped: 'skipped', error: 'failed' }

const entriesWithResults = (
  node: Pick<SceneNode, 'id' | 'isSubgraph'>,
  context: DataLensContext,
): readonly (readonly [string, NodeProgress])[] | undefined => {
  const entries = entriesForNode(node.id, context)
  if (node.isSubgraph && !entries?.some(([, progress]) => progress.unmadeOutputs !== undefined)) return undefined
  return entries
}

/**
 * The header mark of a node that took part in the run, or undefined for a
 * node that did not run, is still running, or cannot be attributed. A
 * failure anywhere marks the node failed; otherwise one state marks itself
 * and a mix of them marks the node ran, naming each state in the words.
 */
export function nodeResultFor(node: Pick<SceneNode, 'id' | 'isSubgraph'>, context: DataLensContext): NodeResult | undefined {
  const entries = entriesWithResults(node, context)
  if (entries === undefined || entries.length === 0) return undefined
  const marks = entries.map(([, progress]) => markOf[progress.state])
  if (marks.some((mark) => mark === undefined)) return undefined
  const kinds = [...new Set(marks as ResultMark[])]
  const mark = kinds.includes('failed') ? 'failed' : kinds.length === 1 ? kinds[0]! : 'ran'
  const skipReason = entries.find(([, progress]) => progress.state === 'skipped')?.[1].skipReason
  const words = kinds.map((kind) => kind === 'skipped' && skipReason !== undefined
    ? t('canvas.results.skippedBecause', { reason: skipReason })
    : t(`canvas.results.${kind}`)).join(', ')
  return { mark, runs: entries.length, words }
}

/** The output rows of one node, or null for a subgraph instance node whose values belong to its inner nodes. */
export function dataPanelForNode(node: SceneNode, context: DataLensContext): readonly DataPanelRow[] | null {
  return deriveDataPanels({ nodes: [node], ...context })[node.id] ?? null
}

/**
 * Each node's readable output rows. A node that did not run, or whose
 * occurrences are unknown, has no rows: its body shows nothing.
 */
export function deriveDataPanels(args: {
  /** Scene nodes of the CURRENT graph view. */
  readonly nodes: readonly { readonly id: string; readonly isSubgraph: boolean; readonly layout?: { readonly pins: readonly OutputPinLabel[] } }[]
  /** Bound execution's per-node progress (runtime node id keyed). */
  readonly execNodes?: Readonly<Record<string, NodeProgress>> | undefined
  /** Occurrence mapping (see deriveCompanions); undefined = abstain. */
  readonly runtimeIdsOf?: ((nodeId: string) => readonly string[]) | undefined
  /** Frozen tab: the document is the run's snapshot (values exact). */
  readonly frozen: boolean
  /** Live-tab exactness oracle (liveExactnessFor); undefined = stale. */
  readonly exactProducer?: ((runtimeId: string) => boolean) | undefined
}): DataPanelMap {
  const panels: Record<string, readonly DataPanelRow[]> = {}
  for (const n of args.nodes) {
    if (n.isSubgraph && entriesWithResults(n, args) === undefined) continue
    const entries = entriesForNode(n.id, args) ?? []
    panels[n.id] = entries.length === 0 ? [] : projectRecordedOutputs(entries, args, undefined, n.layout?.pins).rows
  }
  return panels
}

const markIcons = { ran: 'check', cached: 'ring', skipped: 'minus', failed: 'x' } as const

/** A result as its header mark: the icon in its state's color, the run count beside it, the words as its text. */
export function resultBadge(result: NodeResult, tokens: DesignTokens): NodeBadge {
  const color = result.mark === 'failed' ? tokens.stateColors.error
    : result.mark === 'skipped' ? tokens.colors.warningMark
      : tokens.colors.widgetAffordanceActive
  return {
    id: 'core.result', glyph: result.words, placement: 'title', bare: true, icon: markIcons[result.mark], color,
    ...(result.runs > 1 ? { count: result.runs } : {}),
  }
}
