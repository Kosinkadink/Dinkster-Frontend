/**
 * Replacement orchestration: document scan + apply helpers over the rule
 * registry and planner. Pure functions - the app decides WHEN to scan
 * (document open, schemas loaded) and WHICH plans to dispatch. The app
 * auto-applies applicable migrations unless review mode is selected.
 *
 * Rules CHAIN: A's rule migrates to B, and B is itself migrated by another
 * rule to C. A hop can transform values and move links, so a chain is never
 * shortcut A -> C; each hop is planned against the document state the
 * PREVIOUS hop produced (scratch-applied via the real `node.replace`
 * command, so plan staleness guards hold by construction). A scan item is
 * therefore a chain of one or more hops ending 'terminal' (no rule migrates
 * the final type), or stopped early: 'blocked' (a later hop failed to plan
 * - the planned prefix survives for review), 'cycle' (a hop would revisit a
 * type), or 'depth' (runaway chain).
 *
 * A scan item is `safe` when the chain is terminal and EVERY hop planned
 * with no warning or error. Informational migration archives remain safe.
 * Applying N
 * items batches every hop of every item into ONE `batch` dispatch = one
 * revision, one undo step, all-or-nothing (the batch command runs each
 * sub-invocation against the transaction's working copy, so later hops see
 * earlier writes).
 */

import { createTransactionBuilder } from '../commands/contract.js'
import { REPLACE_COMMANDS } from '../commands/replace-commands.js'
import type { Diagnostic } from '../diagnostics.js'
import type { Json, JsonObject, WorkflowDocument } from '../format/document.js'
import { memberRowsOf } from '../schema/body.js'
import { inputsOf, outputsOf, scopeRowsOf, type InputSpec, type NodeSchema } from '../schema/model.js'
import { isSameTypeMigration, type InputFamilyMapping, type ReplacementRule } from './model.js'
import { planReplacement, sourceStateOf, type NodeReplacePlan, type ReplacementSchemaResolver } from './plan.js'
import type { ReplacementRegistry } from './registry.js'

export { replacementInvocation } from './plan.js'

/** The one command that applies plans - reused here to scratch-apply hops. */
const nodeReplaceCommand = REPLACE_COMMANDS.find((c) => c.id === 'node.replace')!

// ---------------------------------------------------------------------------
// Schema-shipped rule collection
// ---------------------------------------------------------------------------

/**
 * Register every rule the given schemas ship (NodeSchema.replacements) at
 * the 'schema' layer. Malformed rules are skipped with diagnostics naming
 * the shipping schema; call once per registry when a backend's schemas load.
 */
export function registerSchemaRules(
  registry: ReplacementRegistry,
  schemas: Iterable<NodeSchema>,
): readonly Diagnostic[] {
  const diags: Diagnostic[] = []
  for (const schema of schemas) {
    for (const rule of schema.replacements ?? []) {
      const rejected = registry.register('schema', rule)
      diags.push(
        ...rejected.map((d) => ({ ...d, message: `${d.message} (shipped by schema '${schema.type}')` })),
      )
    }
  }
  return diags
}

// ---------------------------------------------------------------------------
// Document scan
// ---------------------------------------------------------------------------

/** A rule may chain this many hops before the scan calls it runaway. */
export const REPLACEMENT_CHAIN_LIMIT = 8

/** One planned migration step: rule matched, plan computed, zero errors. */
export interface ReplacementChainHop {
  readonly rule: ReplacementRule
  readonly plan: NodeReplacePlan
  /** The hop's plan warnings (a warned hop makes the whole item unsafe). */
  readonly diagnostics: readonly Diagnostic[]
}

export type ReplacementChainStatus =
  /** No rule migrates the final type - the chain ran to completion. */
  | 'terminal'
  /** A hop failed to plan; the planned prefix survives for review. */
  | 'blocked'
  /** The next hop would revisit an already-visited type. */
  | 'cycle'
  /** REPLACEMENT_CHAIN_LIMIT hops planned and rules still apply. */
  | 'depth'

export interface ReplacementScanItem {
  readonly graphId: string
  readonly nodeId: string
  readonly sourceType: string
  /**
   * Planned hops in application order. Hop N was planned against the
   * document state hop N-1 produces - never against the original document.
   * Empty when the very first hop failed to plan.
   */
  readonly hops: readonly ReplacementChainHop[]
  /** Node type after the last planned hop (sourceType when hops is empty). */
  readonly terminalType: string
  readonly status: ReplacementChainStatus
  /** First hop's rule (absent when every rule errored) - the common case. */
  readonly rule?: ReplacementRule
  /** First hop's plan - kept for single-hop consumers (badges, popovers). */
  readonly plan?: NodeReplacePlan
  /** Every hop's warnings, plus the blocking hop's errors when stopped. */
  readonly diagnostics: readonly Diagnostic[]
  /** Terminal chain, every hop zero-warning - eligible for auto-apply. */
  readonly safe: boolean
}

/**
 * Plan one node's full migration chain. Rules are tried in registry order
 * (schema > pack > core); the first that PLANS wins - a later rule is never
 * consulted once one produces a plan, even a warned one. Each accepted hop
 * is scratch-applied through the real `node.replace` command and the next
 * hop planned against the result.
 */
function planChain(
  document: WorkflowDocument,
  graphId: string,
  nodeId: string,
  sourceType: string,
  registry: ReplacementRegistry,
  resolve: ReplacementSchemaResolver,
  schemas: readonly NodeSchema[],
  initialRules: readonly ReplacementRule[] = registry.rulesFor(sourceType),
): ReplacementScanItem {
  const hops: ReplacementChainHop[] = []
  const diagnostics: Diagnostic[] = []
  const seen = new Set<string>([sourceType])
  const appliedSameTypeMigrations = new Set<ReplacementRule>()
  const createdLinkIds = new Set<string>()
  let scratch = document
  let currentType = sourceType
  let status: ReplacementChainStatus = 'terminal'
  for (;;) {
    const rules = (hops.length === 0 ? initialRules : registry.rulesFor(currentType))
      .filter((rule) => !appliedSameTypeMigrations.has(rule))
    if (rules.length === 0) break
    if (hops.length >= REPLACEMENT_CHAIN_LIMIT) {
      status = 'depth'
      break
    }
    const failures: Diagnostic[] = []
    let hop: ReplacementChainHop | undefined
    for (const rule of rules) {
      const out = planReplacement(scratch, graphId, nodeId, rule, resolve, schemas)
      if (out.plan) {
        hop = { rule, plan: out.plan, diagnostics: out.diagnostics }
        break
      }
      if (isSameTypeMigration(rule)) {
        if (out.diagnostics.length === 0) continue
        failures.push(...out.diagnostics)
        break
      }
      failures.push(...out.diagnostics)
    }
    if (!hop) {
      if (failures.length > 0) {
        status = 'blocked'
        diagnostics.push(...failures)
      }
      break
    }
    const referencesCreatedLink = [
      ...hop.plan.inputRewires.map((rewire) => rewire.link),
      ...hop.plan.outputRewires.map((rewire) => rewire.link),
      ...hop.plan.dropLinks,
    ].some((linkId) => createdLinkIds.has(linkId))
    if (referencesCreatedLink) {
      status = 'blocked'
      diagnostics.push({
        severity: 'error',
        origin: 'command',
        code: 'replace.chain.createdLink',
        message: `replace: a later hop for '${nodeId}' references an internal link created by an earlier hop; apply the prefix and rescan`,
      })
      break
    }
    const sameTypeMigration = hop.plan.to === currentType &&
      (isSameTypeMigration(hop.rule) || hop.plan.targetSignature !== undefined)
    if (seen.has(hop.plan.to) && !sameTypeMigration) {
      // The looping hop is dropped, not applied: migrating back to a
      // visited type is churn, never progress.
      status = 'cycle'
      break
    }
    // The next hop is planned against this hop's result. With no rule for its type there is no next hop to plan.
    if (!sameTypeMigration && registry.rulesFor(hop.plan.to).length === 0) {
      hops.push(hop)
      diagnostics.push(...hop.diagnostics)
      currentType = hop.plan.to
      break
    }
    const linksBefore = new Set(Object.keys(scratch.graphs[graphId]!.links))
    const tx = createTransactionBuilder(scratch)
    const applyDiags = nodeReplaceCommand.run(
      scratch,
      { plan: hop.plan } as unknown as Json,
      tx,
      { kind: 'initial', schemaResolverFor: () => Object.assign((type: string) => resolve(type, 'target'), resolve) },
    )
    if (applyDiags.some((d) => d.severity === 'error')) {
      // Defensive: the plan was computed against this exact scratch state,
      // so a failed apply means a planner/command disagreement - surface it.
      status = 'blocked'
      diagnostics.push(...applyDiags)
      break
    }
    const nextScratch = tx.result().doc
    if (sameTypeMigration) {
      const repeated = planReplacement(nextScratch, graphId, nodeId, hop.rule, resolve)
      if (repeated.plan !== undefined) {
        status = 'blocked'
        diagnostics.push({
          severity: 'error',
          origin: 'command',
          code: 'replace.migration.nonOneShot',
          message: `replace: same-type migration for '${nodeId}' remains applicable after one application`,
        })
        break
      }
      appliedSameTypeMigrations.add(hop.rule)
    }
    scratch = nextScratch
    for (const linkId of Object.keys(scratch.graphs[graphId]!.links)) {
      if (!linksBefore.has(linkId)) createdLinkIds.add(linkId)
    }
    hops.push(hop)
    diagnostics.push(...hop.diagnostics)
    currentType = hop.plan.to
    seen.add(currentType)
  }
  return {
    graphId,
    nodeId,
    sourceType,
    hops,
    terminalType: currentType,
    status,
    ...(hops.length > 0 ? { rule: hops[0]!.rule, plan: hops[0]!.plan } : {}),
    diagnostics,
    safe: status === 'terminal' && hops.length > 0 && diagnostics.every((entry) => entry.severity === 'info'),
  }
}

/**
 * Find every node a registry rule can migrate and plan its full chain.
 * Subgraph instances ('#...') are never scanned: their schema is derived,
 * not deprecated. Deterministic: graphs and nodes in document iteration
 * order. Chains are planned per node against the original document for
 * review. replacementInvocation composes the selected rule hops against
 * intermediate document states before producing one atomic batch.
 */
export function scanReplacements(
  document: WorkflowDocument,
  registry: ReplacementRegistry,
  resolve: ReplacementSchemaResolver,
  schemas: Iterable<NodeSchema> = [],
): readonly ReplacementScanItem[] {
  const available = [...schemas]
  const items: ReplacementScanItem[] = []
  for (const [graphId, def] of Object.entries(document.graphs)) {
    for (const node of Object.values(def.nodes)) {
      if (node.type.startsWith('#')) continue
      let rules = registry.rulesFor(node.type)
      const metadata = node.ext?.['importer.comfyTranslation']
      const translation = metadata !== null && typeof metadata === 'object' && !Array.isArray(metadata)
        ? metadata as JsonObject : undefined
      const inputs = node.ext?.['importer.inputs']
      const snapshot = inputs !== null && typeof inputs === 'object' && !Array.isArray(inputs)
        ? inputs as JsonObject : undefined
      const sourceClass = translation?.['sourceClass'] ??
        snapshot?.['type']
      if (rules.length === 0 && resolve(node.type, 'target')?.type !== node.type && typeof sourceClass === 'string') {
        // Only an imported node can recover through its recorded ComfyUI class.
        rules = registry.rulesFor(sourceClass).filter((rule) =>
          rule.fromVersion === undefined || node.ext?.['importer.comfyNodeType'] === rule.from &&
            node.ext?.['importer.comfyNodeVersion'] === rule.fromVersion)
          .map(({ fromVersion: _, ...rule }) => ({ ...rule, from: node.type }))
        if (translation !== undefined && typeof snapshot?.['type'] === 'string' && snapshot['type'] !== sourceClass) {
          // Conversion already consumed the ComfyUI interface. Its saved ports
          // must not be interpreted as the original class's ports a second time.
          const targets = new Set(rules.flatMap((rule) => rule.cases.map((candidate) => candidate.to)))
          const target = targets.size === 1 ? resolve([...targets][0]!, 'target') : undefined
          const sourceCase = rules.length === 1 && rules[0]!.cases.length === 1 ? rules[0]!.cases[0] : undefined
          const state = sourceStateOf(def, node)
          const labels = snapshot['labels']
          const savedInputs = new Set([
            ...Object.keys(node.values), ...state.linksIn.keys(), ...state.netsIn.keys(), ...state.boundaryInputs,
            ...(labels !== null && typeof labels === 'object' && !Array.isArray(labels) ? Object.keys(labels) : []),
          ])
          const families: Record<string, InputFamilyMapping> = {}
          for (const row of target === undefined ? [] : scopeRowsOf(target.body)) {
            if (row.kind !== 'group' || row.value?.kind === 'output') continue
            const rows = scopeRowsOf(memberRowsOf(row))
            const template = rows.filter((input): input is InputSpec => input.kind === 'input')
            if (template.length === 0 || template.length !== rows.length) continue
            families[row.id] = { kind: 'copy', sourceFamily: row.id,
              sourceTemplate: { inputs: template.map((input) => input.id) },
              inputs: Object.fromEntries(template.map((input) => [input.id, { kind: 'copy', input: input.id }])),
            }
          }
          rules = target === undefined ? [] : rules.map((rule) => ({ from: node.type,
            ...(rule.fromSignature === undefined ? {} : { fromSignature: rule.fromSignature }),
            cases: [{
            to: target.type,
            inputs: Object.fromEntries([...inputsOf(target), ...scopeRowsOf(target.body).filter((row) => row.kind === 'state')].map((input) =>
              [input.id, savedInputs.has(input.id) ? { kind: 'copy' as const, input: input.id }
                : sourceCase?.inputs?.[input.id] ?? { kind: 'copy' as const, input: input.id }])),
            outputs: Object.fromEntries(outputsOf(target).map((output) =>
              [output.id, state.connectedOutputs.has(output.id) ? output.id : sourceCase?.outputs?.[output.id] ?? output.id])),
            inputFamilies: families,
            outputFamilies: Object.fromEntries(scopeRowsOf(target.body)
              .flatMap((row) => row.kind === 'group' && row.value?.kind === 'output'
                ? [[row.id, { kind: 'copy' as const, sourceFamily: row.id }]] : [])),
            slotVariants: Object.fromEntries(Object.entries(node.dynamic ?? {})
              .flatMap(([path, state]) => state.selected === undefined ? [] : [[path, state.selected]])),
          }] }))
        }
      }
      if (rules.length === 0) continue
      // Undecoded positional widgets cannot safely become replacement defaults.
      const raw = node.ext?.['importer.rawWidgetValues']
      if (node.ext?.['importer.unmarkedWidgets'] === true ||
        translation === undefined && resolve(node.type, 'target') === undefined && Array.isArray(raw) && raw.length > 0) continue
      const item = planChain(document, graphId, node.id, node.type, registry, resolve, available, rules)
      if (item.hops.length > 0 || item.diagnostics.length > 0 || item.status !== 'terminal') items.push(item)
    }
  }
  return items
}
