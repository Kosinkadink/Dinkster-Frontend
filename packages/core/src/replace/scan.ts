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
 * type). Each step must visit a new type or consume a one-shot migration.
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
import { boundaryItems, type GraphDef, type Json, type JsonObject, type NodeData, type WorkflowDocument } from '../format/document.js'
import { isWidgetTapRef } from '../ids.js'
import { subgraphDefIdOf } from '../invariants.js'
import { widgetValueOf } from '../schema/widget-value.js'
import { applyUse, keyPosition, memberRowsOf } from '../schema/body.js'
import { attachReplacementRules, type DecodedReplacementRules } from '../schema/dinkster-wire.js'
import {
  buildGraphConnectivity,
  elabInputsOf,
  elabOutputsOf,
  elaborateInterface,
  valueKeyOf,
  type Connectivity,
} from '../schema/elaborate.js'
import {
  inputsOf,
  isDeprecated,
  outputsOf,
  scopeRowsOf,
  type BodyRow,
  type InputSpec,
  type NodeSchema,
  type OptionRow,
} from '../schema/model.js'
import { isSameTypeMigration, type InputFamilyMapping, type ReplacementRule } from './model.js'
import { declaredChoiceAt, planReplacement, REPLACEMENT_SIGNATURE_EXT_KEY, sourceStateOf, type NodeReplacePlan, type ReplacementSchemaResolver } from './plan.js'
import type { ReplacementRegistry } from './registry.js'

export { replacementInvocation } from './plan.js'

/** The one command that applies plans - reused here to scratch-apply hops. */
const nodeReplaceCommand = REPLACE_COMMANDS.find((c) => c.id === 'node.replace')!

// ---------------------------------------------------------------------------
// Schema-shipped rule collection
// ---------------------------------------------------------------------------

// An editor can transfer a choice that leaves the case's pins unchanged.
// Expand only an explicit equality guard paired with the same target option.
// The normal planner still validates every mapped value and connection.
function transferEditorChoice(schema: NodeSchema, rule: ReplacementRule): ReplacementRule {
  for (const row of schema.body) {
    if (row.kind !== 'editor') continue
    const map = row.widget.options['replacementChoices']
    if (!map || typeof map !== 'object' || Array.isArray(map)) continue
    const paths = (map as Record<string, unknown>)[rule.from]
    if (!paths || typeof paths !== 'object' || Array.isArray(paths)) continue
    const entries = Object.entries(paths)
    if (entries.length !== 1) continue
    const [target, source] = entries[0]!
    if (typeof source !== 'string') continue
    return { ...rule, cases: rule.cases.flatMap(branch => {
      const variants = branch.slotVariants
      if (branch.to !== schema.type || !variants || branch.when?.kind !== 'all') return [branch]
      const guards = branch.when.of
      const match = guards.find(g => g.kind === 'valueEquals' && g.input === source && g.value === variants[target])
      if (!match || match.kind !== 'valueEquals') return [branch]
      const dynamic = Object.fromEntries(Object.entries(variants).map(([path, selected]) => [path, { selected }]))
      const choice = declaredChoiceAt(schema, target, dynamic)
      if (choice?.kind !== 'choice' || choice.leader) return [branch]
      // Only expand the default template. Explicit non-default cases also
      // serve compiled graphs and must not each multiply into every option.
      if (choice.default !== undefined && match.value !== choice.default) return [branch]
      return choice.options.map(({ key }) => ({ ...branch,
        when: { kind: 'all' as const, of: guards.map(g => g === match ? { ...match, value: key } : g) },
        slotVariants: { ...variants, [target]: key },
      }))
    }) }
  }
  return rule
}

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
      // Literal-only upgrades also reach promoted values on subgraph instances.
      // They never replace the node or consume its wires.
      if (toggleMigration(rule)) continue
      const rejected = registry.register('schema', transferEditorChoice(schema, rule))
      diags.push(
        ...rejected.map((d) => ({ ...d, message: `${d.message} (shipped by schema '${schema.type}')` })),
      )
    }
  }
  return diags
}

function toggleMigration(rule: ReplacementRule) {
  const branch = rule.cases[0]
  if (!isSameTypeMigration(rule) || rule.fromVersion || rule.fromSignature || rule.cases.length !== 1 ||
    !branch || (branch.when && branch.when.kind !== 'always')) return undefined
  const fields = Object.entries(branch.inputs ?? {})
  if (fields.length !== 1) return undefined
  const [port, mapping] = fields[0]!
  if (mapping.kind !== 'value' || mapping.input !== port || !rule.migration?.historicalInputs.includes(port) ||
    mapping.transform?.kind !== 'enumRename' || !Object.values(mapping.transform.map).every(v => typeof v === 'boolean')) return undefined
  return { port, map: mapping.transform.map }
}

/** Resolve saved overrides through the local definition, never the latest pack blueprint. */
function promotedTarget(document: WorkflowDocument, node: NodeData, port: string) {
  const seen = new Set<string>()
  while (node.type.startsWith('#')) {
    if (seen.has(node.type)) return undefined
    seen.add(node.type)
    const graph = document.graphs[subgraphDefIdOf(node.type)!]
    const binding = boundaryItems(graph?.boundary, 'inputs').find(item => item.id === port && item.promoted)?.binds
    if (!graph || binding?.kind !== 'port') return undefined
    const target = graph.nodes[binding.node]
    if (!target) return undefined
    node = target
    port = binding.port
  }
  return { type: node.type, port }
}

export function storedToggleReplacements(document: WorkflowDocument, schemas: ReadonlyMap<string, NodeSchema>) {
  const changes: { graphId: string; nodeId: string; inputId: string; value: boolean }[] = []
  for (const graph of Object.values(document.graphs)) {
    for (const node of Object.values(graph.nodes)) {
      for (const [inputId, raw] of Object.entries(node.values)) {
        if (typeof raw !== 'string') continue
        const target = promotedTarget(document, node, inputId)
        if (!target) continue
        for (const rule of schemas.get(target.type)?.replacements ?? []) {
          if (rule.from !== target.type) continue
          const migration = toggleMigration(rule)
          if (migration?.port !== target.port) continue
          const value = migration.map[raw]
          if (typeof value === 'boolean') changes.push({ graphId: graph.id, nodeId: node.id, inputId, value })
        }
      }
    }
  }
  return changes
}

function isDeclaredValueKey(
  rows: readonly OptionRow[],
  values: Readonly<Record<string, Json>>,
  key: string,
  shared?: ReadonlyMap<string, BodyRow>,
): boolean {
  for (const raw of scopeRowsOf(rows)) {
    const row = raw.kind === 'use' ? (shared?.get(raw.id) === undefined ? undefined : applyUse(shared.get(raw.id)!, raw)) : raw
    if (row === undefined || row.kind === 'row') continue
    if (row.kind === 'input' || row.kind === 'state') {
      if (key === row.id) return true
    } else if (row.kind === 'described') {
      if (key === row.id) return true
      const entries = values[row.id]
      if (Array.isArray(entries) && entries.some((entry) => typeof entry === 'object' && entry !== null && (entry as { id?: unknown }).id === key)) {
        return true
      }
    } else if (row.kind === 'choice') {
      if (!key.startsWith(`${row.id}.`)) continue
      const rest = key.slice(row.id.length + 1)
      const choiceShared = new Map(
        scopeRowsOf(row.shared).flatMap((item) => ('id' in item && item.kind !== 'use' ? [[item.id, item] as const] : [])),
      )
      if (isDeclaredValueKey(row.shared, values, rest, choiceShared)) return true
      for (const option of row.options) {
        if (isDeclaredValueKey(option.rows, values, rest, choiceShared)) return true
      }
    } else if (row.kind === 'typeChoice') {
      if (!key.startsWith(`${row.id}.`)) continue
      const rest = key.slice(row.id.length + 1)
      if (isDeclaredValueKey(row.rows, values, rest, shared)) return true
      for (const variant of row.variants ?? []) {
        if (isDeclaredValueKey(variant.rows, values, rest, shared)) return true
      }
    } else if (row.kind === 'group') {
      if (!key.startsWith(`${row.id}.`)) continue
      const afterGroup = key.slice(row.id.length + 1)
      if (row.value !== undefined) {
        if (row.value.kind === 'input' && keyPosition(row.keys, afterGroup) !== undefined) return true
      } else if (row.member !== undefined) {
        const dot = afterGroup.indexOf('.')
        if (dot > 0) {
          const memberKey = afterGroup.slice(0, dot)
          const rest = afterGroup.slice(dot + 1)
          if (keyPosition(row.keys, memberKey) !== undefined && isDeclaredValueKey(row.member, values, rest, shared)) return true
        }
      }
    }
  }
  return false
}

function nodeMatchesCurrentSchema(
  graph: GraphDef,
  node: NodeData,
  schema: NodeSchema,
  connectivity: Connectivity,
): boolean {
  const elaborated = elaborateInterface(schema, node, connectivity)
  if (elaborated.diagnostics.length > 0) return false
  for (const key of Object.keys(node.values)) {
    if (!isDeclaredValueKey(schema.body, node.values, key)) return false
  }
  const state = sourceStateOf(graph, node)
  const tappedInputs = new Set<string>()
  for (const link of Object.values(graph.links)) {
    if (isWidgetTapRef(link.to) && link.to.node === node.id) tappedInputs.add(link.to.tap)
  }
  for (const key of tappedInputs) {
    if (!isDeclaredValueKey(schema.body, node.values, key)) return false
  }
  const activeInputPorts = new Set<string>()
  for (const input of elabInputsOf(elaborated)) {
    const port = input.address.port
    activeInputPorts.add(port)
    const valueKey = valueKeyOf(input)
    if (
      schema.source !== 'subgraph' &&
      input.derivedValue === undefined &&
      input.spec.hidden !== true &&
      input.spec.automatic === undefined &&
      input.spec.widget?.default !== undefined &&
      !Object.hasOwn(node.values, valueKey) &&
      !state.linksIn.has(port) &&
      !state.netsIn.has(port) &&
      !state.boundaryInputs.has(port) &&
      !tappedInputs.has(valueKey)
    ) {
      return false
    }
  }
  for (const port of [...state.linksIn.keys(), ...state.netsIn.keys(), ...state.boundaryInputs]) {
    if (!activeInputPorts.has(port)) return false
  }
  const activeOutputPorts = new Set(elabOutputsOf(elaborated).map((output) => output.address.port))
  for (const port of state.connectedOutputs) {
    if (!activeOutputPorts.has(port)) return false
  }
  return true
}

/**
 * True when `document` holds at least one node whose type is in `sources` and
 * needs its rules checked. Hidden compatibility nodes may still have a
 * valid installed signature even though the pack supplies a successor.
 */
export function documentNeedsReplacementRules(
  document: WorkflowDocument,
  sources: ReadonlySet<string>,
  schemas?: ReadonlyMap<string, NodeSchema>,
): boolean {
  for (const graph of Object.values(document.graphs)) {
    let connectivityOf: ReturnType<typeof buildGraphConnectivity> | undefined
    for (const node of Object.values(graph.nodes)) {
      if (node.type.startsWith('#')) {
        for (const [port, value] of Object.entries(node.values)) {
          if (typeof value !== 'string') continue
          const target = promotedTarget(document, node, port)
          if (!target || !sources.has(target.type)) continue
          const owner = schemas?.get(target.type)
          if (owner && inputsOf(owner).some(input => input.id === target.port && widgetValueOf(input.widget) === 'toggle')) return true
        }
        continue
      }
      const schema = schemas?.get(node.type)
      if (!sources.has(node.type)) {
        if (schema === undefined) {
          const metadata = node.ext?.['importer.comfyTranslation']
          const translation = metadata !== null && typeof metadata === 'object' && !Array.isArray(metadata)
            ? metadata as JsonObject : undefined
          const inputs = node.ext?.['importer.inputs']
          const snapshot = inputs !== null && typeof inputs === 'object' && !Array.isArray(inputs)
            ? inputs as JsonObject : undefined
          const sourceClass = translation?.['sourceClass'] ?? snapshot?.['type']
          if (typeof sourceClass === 'string' && sources.has(sourceClass)) return true
        }
        continue
      }
      if (schema === undefined || isDeprecated(schema) || schema.searchVisibility === 'hidden' || schema.signature === undefined) return true
      const migrated = node.ext?.[REPLACEMENT_SIGNATURE_EXT_KEY]
      const environmentSignature = document.environment?.nodes[node.type]?.signature
      const signature =
        typeof migrated === 'object' &&
        migrated !== null &&
        'type' in migrated &&
        migrated.type === node.type &&
        'signature' in migrated &&
        'environmentSignature' in migrated &&
        migrated['environmentSignature'] === (environmentSignature ?? null)
          ? migrated['signature']
          : environmentSignature
      if (inputsOf(schema).some(input => typeof node.values[input.id] === 'string' && widgetValueOf(input.widget) === 'toggle')) return true
      if (signature === schema.signature) continue
      if (signature !== undefined) return true
      connectivityOf ??= buildGraphConnectivity(graph)
      if (!nodeMatchesCurrentSchema(graph, node, schema, connectivityOf(node.id))) return true
    }
  }
  return false
}

/** True when a raw LiteGraph workflow or any of its subgraphs holds a node whose type is in `sources`. */
export function litegraphNeedsReplacementRules(
  workflow: unknown,
  sources: ReadonlySet<string>,
): boolean {
  const seen = new Set<object>()
  const visit = (candidate: unknown): boolean => {
    if (typeof candidate !== 'object' || candidate === null || Array.isArray(candidate) || seen.has(candidate)) {
      return false
    }
    seen.add(candidate)
    const record = candidate as Record<string, unknown>
    if (Array.isArray(record['nodes'])) {
      for (const entry of record['nodes']) {
        if (typeof entry === 'object' && entry !== null && !Array.isArray(entry)) {
          const type = (entry as Record<string, unknown>)['type']
          if (typeof type === 'string' && sources.has(type)) return true
        }
      }
    }
    const definitions = record['definitions']
    if (typeof definitions === 'object' && definitions !== null && !Array.isArray(definitions)) {
      const subgraphs = (definitions as Record<string, unknown>)['subgraphs']
      if (Array.isArray(subgraphs) && subgraphs.some(visit)) return true
    }
    return false
  }
  return visit(workflow)
}

/**
 * Fetch and attach external replacement rules only when `document` contains a
 * node whose type can be migrated by `replacements.sources`.
 */
export async function resolveSchemasWithReplacementRules(
  document: WorkflowDocument,
  schemas: ReadonlyMap<string, NodeSchema>,
  replacements: { readonly hash: string; readonly sources: ReadonlySet<string> } | undefined,
  fetchRules: (hash: string) => Promise<DecodedReplacementRules>,
): Promise<{ readonly schemas: ReadonlyMap<string, NodeSchema>; readonly diagnostics: readonly Diagnostic[] }> {
  if (replacements === undefined || !documentNeedsReplacementRules(document, replacements.sources, schemas)) {
    return { schemas, diagnostics: [] }
  }
  const decoded = await fetchRules(replacements.hash)
  return { schemas: attachReplacementRules(schemas, decoded), diagnostics: decoded.diagnostics }
}

// ---------------------------------------------------------------------------
// Document scan
// ---------------------------------------------------------------------------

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
      const repeated = planReplacement(nextScratch, graphId, nodeId, hop.rule, resolve, schemas)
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
