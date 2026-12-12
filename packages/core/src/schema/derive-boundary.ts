/**
 * Subgraph boundary -> NodeSchema derivation.
 *
 * A subgraph definition's boundary derives EXACTLY the same NodeSchema model
 * backend nodes parse into - this is what makes "anything that works on a
 * node works on a subgraph" true by construction (architecture section 6).
 * The instance node ('#<defId>') is then typed, connected, muted, promoted,
 * and compiled by code that never knows it is a subgraph.
 *
 * Key rules:
 * - A 'port' binding names one input or output of an inner node by its
 *   flattened id, at any depth of the node's body: a row of a group member,
 *   of a choice's chosen option, or of a type choice. A 'construct'
 *   binding forwards a whole group, choice, type choice or described row.
 * - Widget promotion: a promoted boundary input carries the inner WidgetSpec,
 *   so the instance renders the widget and stores the value under the
 *   boundary id. A non-promoted widget-backed input derives a socket-only
 *   input (forceInput) that is OPTIONAL: unconnected means the inner node's
 *   stored value applies.
 * - Type variables (MatchType) are namespaced per inner node
 *   ('<nodeId>:<templateId>'): unrelated 'T's from different inner nodes stay
 *   distinct, while ports of one inner node sharing a template keep sharing
 *   it on the boundary. A variable bound by a chosen type-choice variant
 *   projects as that concrete type.
 * - Route resolution is STRUCTURAL, shared with compilation via
 *   `resolveBoundaryRoute`: derive and lowering must never interpret the
 *   path independently.
 * - isOutputNode is true iff any inner node resolves to an output-node
 *   schema, and emitsPreviews iff any inner schema declares it; `resolve`
 *   must therefore also answer nested '#<defId>' types (registries resolve
 *   derived schemas recursively).
 */

import { diag, type Diagnostic } from '../diagnostics.js'
import { generatedBoundaryLabel, regionBoundaryLabels } from './boundary-labels.js'
import { isNodeBoundaryBinding, mapBoundaryItems, type BoundaryBinding, type BoundaryItem, type ConstructBoundaryBinding, type DynamicPortState, type GraphDef, type NodeData, type RegionContract, type RouteBoundaryBinding } from '../format/document.js'
import { isPortEndpoint, portAddressKey, type DynamicMemberId } from '../ids.js'
import { subgraphDefIdOf } from '../invariants.js'
import { rerouteBoundaryInput, rerouteInputTargets, rerouteOutputSource } from '../reroute.js'
import { typesCompatible, typesDirectlyCompatible } from './type-relations.js'
import { buildGraphConnectivity, describedEntries, elabInputsOf, elabOutputsOf, elaborateInterface, EMPTY_CONNECTIVITY, type Connectivity } from './elaborate.js'
import { applyUse, choiceScopeRows, framesNamesOf, isRowId, keyPosition, memberKeyAt, memberLimitOf, memberRowsOf, scopeNamesOf } from './body.js'
import { Formula, FormulaRefused, type FormulaScope } from '../mirror/formula.js'
import { allRowsOf, canonicalTypeIdOf, inputsOf, isNumberWidget, scopeRowsOf, typeExprFromTypeId } from './model.js'
import { solveGraphTypes } from './solve.js'
import { uncounted } from '../work-counts.js'
import { normalizedComboOptions } from './combo-options.js'
import { activeLocale, t } from '../i18n/index.js'
import type {
  BodyRow,
  ChoiceSpec,
  DescribedSpec,
  GroupSpec,
  InputSpec,
  NodeSchema,
  OptionRow,
  OuterName,
  OuterScope,
  OuterSource,
  OutputSpec,
  TypeChoiceSpec,
  TypeExpr,
} from './model.js'
import { boundaryButtons, boundaryItems, type BoundaryEntry } from '../format/document.js'
import { buttonWriteFields } from '../actions/steps.js'

/** Resolves node types and optional backend-declared editor roles. */
export interface SchemaResolver {
  (nodeType: string): NodeSchema | undefined
  readonly forEditorRole?: (role: string) => NodeSchema | undefined
  readonly typeDisplayNames?: import('./type-presentation.js').TypeDisplayNames | undefined
  readonly typeAcceptance?: () => import('./type-relations.js').TypeAcceptance | undefined
}

export interface DeriveResult {
  /** Row-local failures retain an inert row; only definition-wide failures withhold the schema. */
  readonly schema?: NodeSchema
  /** Known rows of an incomplete region, for display only, never execution. */
  readonly displaySchema?: NodeSchema
  readonly diagnostics: readonly Diagnostic[]
}

export type WidgetTapResolution =
  | { readonly ok: true; readonly input: InputSpec }
  | { readonly ok: false; readonly code: 'boundary.tapMissing' | 'boundary.tapAmbiguous' | 'boundary.tapUnsupported' }

/**
 * Resolve the one field a widget tap reads on a node as the node stands:
 * top level, in a group's member, under the chosen option, or under a
 * plugged type-led pin, by its flattened id.
 */
export function resolveWidgetTap(
  schema: NodeSchema,
  node: Pick<NodeData, 'values' | 'dynamic' | 'additionalInputs'>,
  tap: string,
  connectivity: Connectivity = EMPTY_CONNECTIVITY,
): WidgetTapResolution {
  const matches = elabInputsOf(elaborateInterface(schema, node, connectivity, { promoteGhosts: false }))
    .filter((candidate) => candidate.address.port === tap)
  if (matches.length !== 1) {
    return { ok: false, code: matches.length === 0 ? 'boundary.tapMissing' : 'boundary.tapAmbiguous' }
  }
  const input = matches[0]!.spec
  return input.widget !== undefined && input.forceInput !== true && input.secret !== true
    ? { ok: true, input }
    : { ok: false, code: 'boundary.tapUnsupported' }
}

const mentionsCombo = (type: TypeExpr): boolean => {
  if (type.kind === 'concrete') return type.name === 'COMBO'
  if (type.kind === 'union') return type.names.includes('COMBO')
  if (type.kind === 'variable') return type.allowedTypes?.some(mentionsCombo) ?? false
  if (type.kind === 'list' || type.kind === 'asset' || type.kind === 'stream') return mentionsCombo(type.element)
  return false
}

const regionSourceMismatch = (source: TypeExpr, expected: TypeExpr): 'error' | 'warning' | undefined => {
  const runtimeType = canonicalTypeIdOf(source)
  if (runtimeType === undefined || typesDirectlyCompatible(source, expected)) return undefined
  return mentionsCombo(source) || mentionsCombo(expected) ? 'error' : 'warning'
}

// ---------------------------------------------------------------------------
// Type freshening (per inner node)
// ---------------------------------------------------------------------------

const NO_TYPE_BINDINGS: ReadonlyMap<string, TypeExpr> = new Map()

/** Namespace a type expression's unbound variables by inner node id. */
function freshenType(
  type: TypeExpr,
  nodeId: string,
  bindings: ReadonlyMap<string, TypeExpr> = NO_TYPE_BINDINGS,
): TypeExpr {
  switch (type.kind) {
    case 'record':
      return type.templateId === undefined ? type : { ...type, templateId: `${nodeId}:${type.templateId}` }
    case 'tuple':
      return { ...type, elements: type.elements.map((element) => freshenType(element, nodeId, bindings)) }
    case 'tuple_element':
      return type.element === undefined ? type : { ...type, element: freshenType(type.element, nodeId, bindings) }
    case 'variable': {
      const bound = bindings.get(type.templateId)
      if (bound !== undefined) return bound
      return {
        kind: 'variable',
        templateId: `${nodeId}:${type.templateId}`,
        ...(type.allowedTypes
          ? { allowedTypes: type.allowedTypes.map((t) => freshenType(t, nodeId, bindings)) }
          : {}),
      }
    }
    case 'list':
    case 'asset':
    case 'stream':
      return { kind: type.kind, element: freshenType(type.element, nodeId, bindings) }
    default:
      return type
  }
}

// ---------------------------------------------------------------------------
// Structural route resolution (shared by derivation AND compile lowering)
// ---------------------------------------------------------------------------

/** One box crossed on the way to a binding's target. */
export type RouteHop =
  | { readonly kind: 'member'; readonly familyPath: string; readonly spec: GroupSpec; readonly member: DynamicMemberId }
  /** A choice: the target exists under each of `options`. */
  | { readonly kind: 'combo'; readonly constructPath: string; readonly options: readonly string[]; readonly spec: ChoiceSpec }
  /** A type choice's rows, which exist while its pin is wired or a variant is chosen. */
  | { readonly kind: 'slot'; readonly constructPath: string; readonly spec: TypeChoiceSpec }
  | { readonly kind: 'slotVariant'; readonly constructPath: string; readonly key: string; readonly spec: TypeChoiceSpec }

export const memberHopsOf = (hops: readonly RouteHop[]): readonly Extract<RouteHop, { kind: 'member' }>[] =>
  hops.filter((h): h is Extract<RouteHop, { kind: 'member' }> => h.kind === 'member')

/** The node's dynamic state, keyed by flattened id at every depth. */
export function scopeAt(node: Pick<NodeData, 'dynamic'>, _hops?: readonly RouteHop[]): Readonly<Record<string, DynamicPortState>> | undefined {
  return node.dynamic
}

export type RouteTerminal =
  | {
      readonly kind: 'port'
      /** The input or output, with its flattened id. A type choice's pin is an input. */
      readonly slot: InputSpec | OutputSpec
    }
  | {
      readonly kind: 'family'
      readonly declaring: GroupSpec
      /** Flattened id of the group (== binding.port). */
      readonly familyPath: string
    }
  | {
      /** A choice, a type choice with variants, or a described row: a box, not a port. */
      readonly kind: 'construct'
      readonly row: ChoiceSpec | TypeChoiceSpec | DescribedSpec
      readonly constructPath: string
    }

export interface BoundaryRoute {
  readonly side: 'input' | 'output'
  /** Top-scope row the route enters through. */
  readonly topItem: BodyRow
  readonly hops: readonly RouteHop[]
  readonly terminal: RouteTerminal
}

export type RouteResult =
  | { readonly ok: true; readonly route: BoundaryRoute }
  | { readonly ok: false; readonly code: string; readonly message: string }

/** Whether any output sits inside a row, so a route to it is on the output side. */
function holdsOutput(row: OptionRow): boolean {
  switch (row.kind) {
    case 'output': return true
    case 'section': case 'row': return row.rows.some(holdsOutput)
    case 'group': return (row.value !== undefined ? [row.value] : row.member ?? []).some(holdsOutput)
    case 'choice': return [...row.shared, ...row.options.flatMap((option) => option.rows)].some(holdsOutput)
    case 'typeChoice': return [...row.rows, ...(row.variants ?? []).flatMap((variant) => variant.rows)].some(holdsOutput)
    case 'described': return row.kinds.some((kind) => kind.kind === 'output')
    default: return false
  }
}

/** An explicit choice narrows a port binding; otherwise preserve its match domain. */
function slotTypeOf(choice: TypeChoiceSpec, selected?: string | null): TypeExpr {
  const variant = choice.variants?.find((variant) => variant.key === selected)
  if (variant !== undefined) return variant.type
  if (choice.typeVariable !== undefined && choice.default === undefined && choice.variants !== undefined) {
    return { kind: 'variable', templateId: choice.typeVariable, allowedTypes: choice.variants.map(({ type }) => type) }
  }
  if (choice.type !== undefined) return choice.type
  const variants = choice.variants ?? []
  if (variants.length === 1) return variants[0]!.type
  if (variants.length > 1 && variants.every((variant) => variant.type.kind === 'concrete')) {
    const names = [...new Set(variants.map((variant) => (variant.type as Extract<TypeExpr, { kind: 'concrete' }>).name))]
    return names.length === 1 ? { kind: 'concrete', name: names[0]! } : { kind: 'union', names }
  }
  return { kind: 'wildcard' }
}

/**
 * Resolve a binding's flattened port id against a schema's body
 * STRUCTURALLY: each segment names a row of the current scope, a group's
 * member key, or a row inside a choice or a type choice. A top-level port's
 * exact id takes precedence: derived boundary ports can hold dots from their
 * original inner address. A member key is checked against the group's
 * naming rule. The `kind` fit (port vs family) is checked by the
 * CALLER so kind mismatches get precise diagnostics. `values` lets a route
 * reach the rows of a described row.
 */
export function resolveBoundaryRoute(
  schema: NodeSchema,
  binding: BoundaryBinding,
  expectedSide?: 'input' | 'output',
  values?: Readonly<Record<string, unknown>>,
  _dynamic?: NodeData['dynamic'],
  choices?: Readonly<Record<string, string>>,
): RouteResult {
  if (binding.kind === 'unbound') return { ok: false, code: 'boundary.unboundRoute', message: 'a structural boundary has no node port route' }
  if (binding.kind === 'widgetTap') {
    return { ok: false, code: 'boundary.tapRoute', message: `widget tap '${binding.tap}' is not a port or family route` }
  }
  const path = binding.port as string
  const directPorts = scopeRowsOf(schema.body).filter((row): row is InputSpec | OutputSpec =>
    (row.kind === 'input' || row.kind === 'output') && row.id === path)
  const direct = expectedSide === undefined ? directPorts[0] : directPorts.find((row) => row.kind === expectedSide)
  if (binding.kind !== 'construct' && direct !== undefined) {
    return { ok: true, route: { side: direct.kind, topItem: direct, hops: [], terminal: { kind: 'port', slot: direct } } }
  }
  const segs = path.split('.')
  let found: BoundaryRoute | undefined
  let problem: { code: string; message: string } | undefined

  const walk = (
    rows: readonly OptionRow[],
    index: number,
    prefix: string,
    hops: readonly RouteHop[],
    topItem: BodyRow | undefined,
    shared?: ReadonlyMap<string, BodyRow>,
  ): void => {
    const seg = segs[index]
    for (const raw of scopeRowsOf(rows)) {
      if (raw.kind === 'row' || raw.kind === 'note' || raw.kind === 'editor' || raw.kind === 'button' || raw.kind === 'section') continue
      let row: BodyRow
      if (raw.kind === 'use') {
        const base = shared?.get(raw.id)
        if (base === undefined) continue
        row = applyUse(base, raw)
      } else row = raw
      if (row.kind === 'row' || row.kind === 'section' || row.kind === 'note' || row.kind === 'editor' || row.kind === 'button' || row.id !== seg) continue
      const full = `${prefix}${row.id}`
      const top = topItem ?? row
      const last = index === segs.length - 1
      switch (row.kind) {
        case 'input':
        case 'output':
          if (last || row.unavailable?.construct === true) {
            const route: BoundaryRoute = { side: row.kind, topItem: top, hops, terminal: { kind: 'port', slot: { ...row, id: last ? full : path } } }
            // A port and a construct may share an id, as can both port sides.
            if (binding.kind === 'construct' || expectedSide !== undefined && row.kind !== expectedSide) {
              found ??= route
              continue
            }
            found = route
          } else continue
          break
        case 'group':
          if (last) {
            found = { side: holdsOutput(row) && expectedSide !== 'input' ? 'output' : 'input', topItem: top, hops, terminal: { kind: 'family', declaring: row, familyPath: full } }
            break
          }
          {
            const key = segs[index + 1]!
            if (keyPosition(row.keys, key) === undefined) {
              problem = { code: 'boundary.memberPath', message: `'${key}' is not a member key group '${full}' can make` }
              break
            }
            const memberHops: readonly RouteHop[] = [...hops, { kind: 'member', familyPath: full, spec: row, member: key as DynamicMemberId }]
            if (row.value !== undefined) {
              if (index + 1 === segs.length - 1) {
                found = { side: row.value.kind, topItem: top, hops: memberHops, terminal: { kind: 'port', slot: { ...row.value, id: `${full}.${key}` } } }
              }
            } else {
              walk(row.member ?? [], index + 2, `${full}.${key}.`, memberHops, top)
            }
          }
          break
        case 'choice':
          if (last) {
            found = { side: 'input', topItem: top, hops, terminal: { kind: 'construct', row, constructPath: full } }
            break
          }
          {
            const sharedRows = new Map(row.shared.filter((item) => item.kind !== 'row').map((item) => [(item as { id: string }).id, item]))
            const options: string[] = []
            let reached: BoundaryRoute | undefined
            const selected = choices?.[full] ?? _dynamic?.[full]?.selected ?? row.default
            for (const option of row.options) {
              found = undefined
              walk(option.rows, index + 1, `${full}.`, [...hops, { kind: 'combo', constructPath: full, options: [], spec: row }], top, sharedRows)
              const here = found as BoundaryRoute | undefined
              if (here !== undefined) {
                options.push(option.key)
                if (reached === undefined || option.key === selected) reached = here
              }
            }
            found = reached === undefined ? undefined : {
              ...reached,
              hops: reached.hops.map((hop) => hop.kind === 'combo' && hop.constructPath === full ? { ...hop, options } : hop),
            }
          }
          break
        case 'typeChoice':
          if (last) {
            found = binding.kind !== 'construct'
              ? { side: 'input', topItem: top, hops, terminal: { kind: 'port', slot: { kind: 'input', id: full, type: slotTypeOf(row, choices?.[full] ?? _dynamic?.[full]?.selected), optional: true, ...(typeof row.displayName === 'string' ? { displayName: row.displayName } : {}) } } }
              : { side: 'input', topItem: top, hops, terminal: { kind: 'construct', row, constructPath: full } }
            if (expectedSide === 'output' && binding.kind === 'port') continue
            break
          }
          walk(row.rows, index + 1, `${full}.`, [...hops, { kind: 'slot', constructPath: full, spec: row }], top)
          if (found === undefined) {
            let reached: BoundaryRoute | undefined
            const selected = choices?.[full] ?? _dynamic?.[full]?.selected
            for (const variant of row.variants ?? []) {
              found = undefined
              walk(variant.rows, index + 1, `${full}.`, [...hops, { kind: 'slotVariant', constructPath: full, key: variant.key, spec: row }], top)
              const here = found as BoundaryRoute | undefined
              if (here !== undefined && (reached === undefined || variant.key === selected)) reached = here
            }
            found = reached
          }
          break
        case 'described':
          if (last) {
            found = { side: 'input', topItem: top, hops, terminal: { kind: 'construct', row, constructPath: full } }
            break
          }
          if (index + 1 === segs.length - 1 && values !== undefined) {
            const entries = describedEntries(row, values[full] ?? undefined, full)
            const entry = typeof entries === 'string' ? undefined : entries.find((candidate) => candidate.id === segs[index + 1])
            const kind = entry === undefined ? undefined : row.kinds.find((candidate) => candidate.id === entry.kind)
            if (entry !== undefined && kind !== undefined) {
              found = { side: kind.kind, topItem: top, hops, terminal: { kind: 'port', slot: { ...kind, id: `${full}.${entry.id}`, displayName: entry.label } } }
            }
          }
          break
        case 'state':
          break
      }
      return
    }
  }
  walk(schema.body, 0, '', [], undefined)
  // A type choice can supply the requested input even when a same-id output exists.
  // Retain an opposite-side dotted port only after structural lookup, for diagnostics.
  const opposite = directPorts[0]
  if (found === undefined && opposite !== undefined) {
    found = { side: opposite.kind, topItem: opposite, hops: [], terminal: { kind: 'port', slot: opposite } }
  }
  if (found !== undefined) {
    if (expectedSide !== undefined && found.side !== expectedSide && found.terminal.kind === 'port' && found.terminal.slot.kind === expectedSide) return { ok: true, route: { ...found, side: expectedSide } }
    return { ok: true, route: found }
  }
  if (problem !== undefined) return { ok: false, ...problem }
  return { ok: false, code: 'boundary.unknownPort', message: `no port '${path}' on '${schema.type}'` }
}

/** The definition-local dynamic state of a group, keyed by its flattened id. */
export function familyStateAt(
  node: Pick<NodeData, 'dynamic'>,
  _hops: readonly RouteHop[],
  familyPath: string,
): DynamicPortState | undefined {
  return node.dynamic?.[familyPath]
}

// ---------------------------------------------------------------------------
// Whole constructs on a subgraph node
// ---------------------------------------------------------------------------

/**
 * The members a definition's inner node holds in a group the subgraph node
 * shows whole, and the first position past them. Those members stay inside
 * the definition; each subgraph node's own members come after them.
 */
export function interiorMembersOf(group: GroupSpec, node: NodeData, path: string, graph: GraphDef): { readonly members: readonly string[]; readonly next: number } {
  if (typeof group.grows !== 'string') return { members: [], next: 0 }
  const state = node.dynamic?.[path]
  const connected = buildGraphConnectivity(graph)(node.id)
  const referenced = [...Object.keys(node.values), ...(connected.inputPorts?.() ?? []), ...(connected.outputPorts?.() ?? [])]
  // An unused minimum is the bare node's empty affordance, not a member
  // contributed by the definition ahead of this use's incoming members.
  const members = (state?.members ?? []).filter((key, index) => group.grows !== 'link' || index >= group.minMembers ||
    referenced.some((port) => port === `${path}.${key}` || port.startsWith(`${path}.${key}.`)))
  if (group.keys.kind === 'named') return { members, next: 0 }
  const keys = group.keys
  return { members, next: Math.max(group.grows === 'link' ? 0 : state?.seq ?? 0, 0, ...members.map((key) => (keyPosition(keys, key) ?? -1) + 1)) }
}

/**
 * The inner node's key for a member a subgraph node owns: a numbered key
 * moves past the definition's own members, a named key is the same name (the
 * subgraph node is offered only the names the definition leaves free), and a
 * counted member is its position on both.
 */
export function innerMemberKey(group: GroupSpec, interior: { readonly next: number }, key: string): string | undefined {
  if (typeof group.grows !== 'string' || group.keys.kind === 'named') return key
  const position = keyPosition(group.keys, key)
  return position === undefined ? undefined : memberKeyAt(group.keys, interior.next + position)
}

/** The subgraph node's key for an inner member: undefined for a member the definition owns. */
export function outerMemberKey(group: GroupSpec, interior: { readonly members: readonly string[]; readonly next: number }, key: string): string | undefined {
  if (typeof group.grows !== 'string') return key
  if (group.keys.kind === 'named') return interior.members.includes(key) ? undefined : key
  const position = keyPosition(group.keys, key)
  return position === undefined || position < interior.next ? undefined : memberKeyAt(group.keys, position - interior.next)
}

/** The row a construct route reaches. */
export function constructRowOf(route: BoundaryRoute): GroupSpec | ChoiceSpec | TypeChoiceSpec | DescribedSpec | undefined {
  if (route.terminal.kind === 'family') return route.terminal.declaring
  if (route.terminal.kind === 'construct') return route.terminal.row
  return undefined
}

/** Whether rows hold a field or an input: a construct of outputs only sits among the outputs. */
function holdsInput(list: readonly OptionRow[]): boolean {
  return scopeRowsOf(list).some((entry) =>
    entry.kind === 'input' || entry.kind === 'choice' || entry.kind === 'typeChoice' || entry.kind === 'use' ||
    (entry.kind === 'described' && entry.kinds.some((kind) => kind.kind === 'input')) ||
    (entry.kind === 'group' && holdsInput(memberRowsOf(entry))))
}

/** A construct a row sits in, as a subgraph can show it whole. */
export interface EnclosingConstruct {
  readonly path: string
  readonly kind: 'group' | 'choice' | 'typeChoice' | 'described'
  readonly label: string
  /** Where it sits among a subgraph node's rows: a group of outputs only is an output. */
  readonly side: 'inputs' | 'outputs'
}

/**
 * The constructs a row is in, outermost first, the row itself included when
 * it is one: what "Show on subgraph node" offers to show whole from it.
 */
export function constructsAround(schema: NodeSchema, port: string): readonly EnclosingConstruct[] {
  const found: EnclosingConstruct[] = []
  const segs = port.split('.')
  let rows: readonly OptionRow[] = schema.body
  let prefix = ''
  for (let index = 0; index < segs.length; index++) {
    const row = rowById(rows, segs[index]!)
    if (row === undefined) break
    const full = `${prefix}${row.id}`
    if (row.kind === 'group' || row.kind === 'choice' || row.kind === 'typeChoice' || row.kind === 'described') {
      const label = typeof row.displayName === 'string' && row.displayName !== '' ? row.displayName : row.id.replaceAll('_', ' ').toLowerCase()
      found.push({ path: full, kind: row.kind, label, side: holdsInput([row]) ? 'inputs' : 'outputs' })
    }
    if (row.kind === 'group') {
      rows = memberRowsOf(row)
      prefix = `${full}.${segs[++index]}.`
    } else if (row.kind === 'choice') {
      rows = choiceScopeRows(row)
      prefix = `${full}.`
    } else if (row.kind === 'typeChoice') {
      rows = [...row.rows, ...(row.variants ?? []).flatMap((variant) => variant.rows)]
      prefix = `${full}.`
    } else break
  }
  return found
}

/** Find a row of one scope by id, looking through layout boxes. */
const rowById = (rows: readonly OptionRow[], id: string): Exclude<BodyRow, { kind: 'row' }> | undefined =>
  scopeRowsOf(rows).find((row): row is Exclude<BodyRow, { kind: 'row' }> => row.kind !== 'use' && row.kind !== 'row' && row.id === id)

/**
 * The scopes around a row, outermost first, with each scope's flattened
 * prefix: what a formula inside that row reads besides the row's own scope.
 */
function scopesAround(body: readonly BodyRow[], path: string): readonly { readonly rows: readonly OptionRow[]; readonly prefix: string }[] {
  const frames: { rows: readonly OptionRow[]; prefix: string }[] = [{ rows: body, prefix: '' }]
  const segs = path.split('.')
  let rows: readonly OptionRow[] = body
  let prefix = ''
  for (let index = 0; index < segs.length - 1; index++) {
    const row = rowById(rows, segs[index]!)
    if (row === undefined) break
    const full = `${prefix}${row.id}`
    if (row.kind === 'group') {
      rows = memberRowsOf(row)
      prefix = `${full}.${segs[++index]}.`
    } else if (row.kind === 'choice') {
      rows = choiceScopeRows(row)
      prefix = `${full}.`
    } else if (row.kind === 'typeChoice') {
      rows = [...row.rows, ...(row.variants ?? []).flatMap((variant) => variant.rows)]
      prefix = `${full}.`
    } else break
    frames.push({ rows, prefix })
  }
  return frames
}

/** Name every unbound type variable inside a construct by its inner node. */
function freshenRow<T extends OptionRow>(row: T, nodeId: string, bindings: ReadonlyMap<string, TypeExpr>): T {
  const type = (t: TypeExpr): TypeExpr => freshenType(t, nodeId, bindings)
  const rows = <R extends OptionRow>(list: readonly R[]): R[] => list.map((item) => freshenRow(item, nodeId, bindings))
  const r = row as OptionRow
  switch (r.kind) {
    case 'input':
    case 'output':
    case 'state':
      return { ...r, type: type(r.type) } as unknown as T
    case 'section':
    case 'row':
      return { ...r, rows: rows(r.rows) } as unknown as T
    case 'group':
      return {
        ...r,
        ...(r.value !== undefined ? { value: freshenRow(r.value, nodeId, bindings) } : {}),
        ...(r.member !== undefined ? { member: rows(r.member) } : {}),
      } as unknown as T
    case 'choice':
      return { ...r, shared: rows(r.shared), options: r.options.map((option) => ({ ...option, rows: rows(option.rows) })) } as unknown as T
    case 'typeChoice':
      return {
        ...r,
        ...(r.typeVariable !== undefined ? { typeVariable: `${nodeId}:${r.typeVariable}` } : {}),
        rows: rows(r.rows),
        ...(r.type !== undefined ? { type: type(r.type) } : {}),
        ...(r.variants !== undefined ? { variants: r.variants.map((variant) => ({ ...variant, type: type(variant.type), rows: rows(variant.rows) })) } : {}),
      } as unknown as T
    case 'described':
      return { ...r, kinds: r.kinds.map((kind) => ({ ...kind, type: type(kind.type) })) } as unknown as T
    default:
      return row
  }
}

/**
 * Start a construct's fields where the definition's inner node holds them:
 * a stored value becomes the default of its field, and a stored option the
 * default of its choice. Members of a group stay inside the definition.
 */
function withStoredDefaults<T extends OptionRow>(row: T, prefix: string, node: NodeData): T {
  const values = node.values
  const under = <R extends OptionRow>(list: readonly R[], at: string): R[] => list.map((item) => withStoredDefaults(item, at, node))
  const r = row as OptionRow
  switch (r.kind) {
    case 'input': {
      const path = prefix + r.id
      if (!Object.hasOwn(values, path)) return row
      const { automatic: _automatic, ...fixed } = r
      return (r.widget !== undefined
        ? { ...fixed, widget: { ...r.widget, default: values[path] } }
        : { ...fixed, ext: { ...r.ext, default: values[path] } }) as unknown as T
    }
    case 'state': {
      const path = prefix + r.id
      return (Object.hasOwn(values, path) ? { ...r, default: values[path] } : row) as T
    }
    case 'use': {
      const path = prefix + r.id
      return (Object.hasOwn(values, path) ? { ...r, default: values[path] } as unknown as T : row)
    }
    case 'section':
    case 'row':
      return { ...r, rows: under(r.rows, prefix) } as unknown as T
    case 'choice': {
      const path = prefix + r.id
      const selected = node.dynamic?.[path]?.selected
      const keyed = selected !== undefined && r.options.some((option) => option.key === selected) ? { default: selected } : {}
      return {
        ...r,
        ...keyed,
        shared: under(r.shared, `${path}.`),
        options: r.options.map((option) => ({ ...option, rows: under(option.rows, `${path}.`) })),
      } as unknown as T
    }
    case 'typeChoice': {
      const path = prefix + r.id
      const selected = node.dynamic?.[path]?.selected
      return {
        ...r,
        ...(selected !== undefined && r.variants?.some((variant) => variant.key === selected) ? { default: selected } : {}),
        rows: under(r.rows, `${path}.`),
        ...(r.variants !== undefined ? { variants: r.variants.map((variant) => ({ ...variant, rows: under(variant.rows, `${path}.`) })) } : {}),
      } as unknown as T
    }
    case 'described': {
      const path = prefix + r.id
      const entryDefaults = Object.fromEntries(Object.entries(values)
        .filter(([key]) => key.startsWith(`${path}.`))
        .map(([key, value]) => [key.slice(path.length + 1), value]))
      return {
        ...r,
        ...(Object.hasOwn(values, path) ? { default: values[path] } : {}),
        ...(Object.keys(entryDefaults).length > 0 ? { entryDefaults: { ...r.entryDefaults, ...entryDefaults } } : {}),
      } as unknown as T
    }
    default:
      return row
  }
}

/** A construct's shape, without its name: two constructs one row may drive must match. */
export const constructShapeKey = (row: GroupSpec | ChoiceSpec | TypeChoiceSpec | DescribedSpec): string => {
  const { id: _id, displayName: _name, tooltip: _tooltip, ...shape } = row
  return JSON.stringify(shape)
}

// ---------------------------------------------------------------------------
// Boundary -> NodeSchema derivation
// ---------------------------------------------------------------------------

/**
 * The subgraph node's body in the order the boundary stores it: each derived
 * row at its item's place, inside the stored sections and lines. A line left
 * with one row draws that row alone.
 */
function arrangedBody(entries: readonly BoundaryEntry[], derived: readonly BodyRow[]): BodyRow[] {
  const byId = new Map(derived.flatMap((row) => 'id' in row && typeof row.id === 'string' ? [[row.id, row] as const] : []))
  const arrange = (rows: readonly BoundaryEntry[]): BodyRow[] => rows.flatMap((entry): BodyRow[] => {
    if (entry.kind === 'section') {
      return [{
        kind: 'section', id: entry.id, rows: arrange(entry.rows) as OptionRow[],
        ...(entry.displayName !== undefined ? { displayName: entry.displayName } : {}),
        ...(entry.collapsedByDefault ? { collapsedByDefault: true } : {}),
        ...(entry.openName === false ? { openName: false as const } : {}),
      }]
    }
    if (entry.kind === 'line') {
      const cells = entry.rows.flatMap((cell) => {
        const row = byId.get(cell.id)
        return row !== undefined ? [row] : []
      })
      return cells.length > 1 ? [{ kind: 'row', rows: cells as InputSpec[] }] : cells
    }
    const row = byId.get(entry.id)
    if (row === undefined) return []
    return [row]
  })
  return arrange(entries)
}

declare const __DINKSTER_COMPARE_INTERFACES__: boolean

const comparing = typeof __DINKSTER_COMPARE_INTERFACES__ !== 'undefined' && __DINKSTER_COMPARE_INTERFACES__

type InnerNodeResolver = (node: NodeData) => NodeSchema | undefined

/**
 * One question a derivation asked its resolvers, with the answer it got.
 * Plain data, so a kept result holds no resolver and through it no document.
 */
type DerivationRead =
  | { readonly kind: 'type' | 'role'; readonly name: string; readonly answer: NodeSchema | undefined }
  | { readonly kind: 'inner'; readonly node: NodeData; readonly answer: NodeSchema | undefined }
  | { readonly kind: 'displayNames' | 'acceptance' | 'hasRoles' | 'hasAcceptance'; readonly answer: unknown }

function sameAnswer(read: DerivationRead, resolve: SchemaResolver, resolveInnerNode: InnerNodeResolver | undefined): boolean {
  switch (read.kind) {
    case 'type': return resolve(read.name) === read.answer
    case 'role': return resolve.forEditorRole?.(read.name) === read.answer
    case 'inner': return resolveInnerNode?.(read.node) === read.answer
    case 'displayNames': return resolve.typeDisplayNames === read.answer
    case 'acceptance': return resolve.typeAcceptance?.() === read.answer
    case 'hasRoles': return (resolve.forEditorRole !== undefined) === read.answer
    case 'hasAcceptance': return (resolve.typeAcceptance !== undefined) === read.answer
  }
}

interface KeptDerivation {
  readonly nodes: GraphDef['nodes']
  readonly links: GraphDef['links']
  readonly nets: GraphDef['nets']
  readonly reroutes: GraphDef['reroutes']
  readonly boundary: GraphDef['boundary'] | undefined
  /** Each node that uses a definition as a region holds its own copy of the contract. */
  readonly region: string | undefined
  readonly untilConnected: boolean
  readonly regionInputMayBeAbsent: boolean
  readonly innerNodes: boolean
  readonly locale: string
  readonly reads: readonly DerivationRead[]
  readonly result: DeriveResult
}

const keptDerivations = new WeakMap<GraphDef, KeptDerivation[]>()
// One definition is read as a plain subgraph and as each kind of region that uses it.
const KEPT_DERIVATIONS_PER_GRAPH = 8
// A test build's comparison of one definition reuses the definitions inside it without comparing each again.
let comparingDerivation = false

function sameDerived(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true
  if (a === null || b === null || typeof a !== 'object' || typeof b !== 'object') return false
  if (Array.isArray(a) || Array.isArray(b)) {
    return Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((value, index) => sameDerived(value, b[index]))
  }
  const keys = Object.keys(a)
  return keys.length === Object.keys(b).length && keys.every((key) => Object.hasOwn(b, key) &&
    sameDerived((a as Record<string, unknown>)[key], (b as Record<string, unknown>)[key]))
}

/**
 * The interface a definition shows to the graphs that use it. It is worked
 * out once for a graph object and reused while every question it asked its
 * resolvers still gets the same answer, so an edit elsewhere in the workflow
 * does not solve the definition again. A changed definition is a new graph
 * object; a changed definition inside it or a changed node type answers one
 * of the questions differently. Test builds work every reused result out
 * again and fail on a difference.
 */
export function deriveBoundarySchema(
  graph: GraphDef,
  resolve: SchemaResolver,
  region?: RegionContract,
  resolveInnerNode?: InnerNodeResolver,
  untilConnected = false,
  regionInputMayBeAbsent = false,
): DeriveResult {
  const locale = activeLocale.get().tag
  const regionKey = region === undefined ? undefined : JSON.stringify(region)
  const kept = (keptDerivations.get(graph) ?? []).filter((entry) => entry.nodes === graph.nodes && entry.links === graph.links &&
    entry.nets === graph.nets && entry.reroutes === graph.reroutes && entry.boundary === graph.boundary)
  const found = kept.find((entry) => entry.region === regionKey && entry.untilConnected === untilConnected &&
    entry.regionInputMayBeAbsent === regionInputMayBeAbsent && entry.innerNodes === (resolveInnerNode !== undefined) &&
    entry.locale === locale && entry.reads.every((read) => sameAnswer(read, resolve, resolveInnerNode)))
  if (found !== undefined) {
    if (comparing && !comparingDerivation) {
      comparingDerivation = true
      try {
        const fresh = uncounted(() => deriveBoundarySchemaFromNothing(graph, resolve, region,
          resolveInnerNode ?? ((node) => resolve(node.type)), untilConnected, regionInputMayBeAbsent))
        if (!sameDerived(fresh, found.result)) throw new Error(`The kept interface of definition '${graph.id}' differs from a fresh one`)
      } finally {
        comparingDerivation = false
      }
    }
    return found.result
  }
  const reads: DerivationRead[] = []
  const types = new Map<string, NodeSchema | undefined>()
  const roles = new Map<string, NodeSchema | undefined>()
  const forEditorRole = resolve.forEditorRole
  const typeAcceptance = resolve.typeAcceptance
  let acceptance: { readonly answer: ReturnType<NonNullable<SchemaResolver['typeAcceptance']>> } | undefined
  reads.push({ kind: 'hasRoles', answer: forEditorRole !== undefined }, { kind: 'hasAcceptance', answer: typeAcceptance !== undefined },
    { kind: 'displayNames', answer: resolve.typeDisplayNames })
  const recording: SchemaResolver = Object.assign(
    (nodeType: string) => {
      if (!types.has(nodeType)) {
        const answer = resolve(nodeType)
        types.set(nodeType, answer)
        reads.push({ kind: 'type', name: nodeType, answer })
      }
      return types.get(nodeType)
    },
    {
      ...(forEditorRole === undefined ? {} : { forEditorRole: (role: string) => {
        if (!roles.has(role)) {
          const answer = forEditorRole(role)
          roles.set(role, answer)
          reads.push({ kind: 'role', name: role, answer })
        }
        return roles.get(role)
      } }),
      typeDisplayNames: resolve.typeDisplayNames,
      ...(typeAcceptance === undefined ? {} : { typeAcceptance: () => {
        if (acceptance === undefined) {
          acceptance = { answer: typeAcceptance() }
          reads.push({ kind: 'acceptance', answer: acceptance.answer })
        }
        return acceptance.answer
      } }),
    },
  )
  // The derivation asks for each inner node once.
  const result = deriveBoundarySchemaFromNothing(graph, recording, region,
    resolveInnerNode === undefined ? (node) => recording(node.type) : (node) => {
      const answer = resolveInnerNode(node)
      reads.push({ kind: 'inner', node, answer })
      return answer
    }, untilConnected, regionInputMayBeAbsent)
  keptDerivations.set(graph, [{
    nodes: graph.nodes, links: graph.links, nets: graph.nets, reroutes: graph.reroutes, boundary: graph.boundary, region: regionKey,
    untilConnected, regionInputMayBeAbsent, innerNodes: resolveInnerNode !== undefined, locale, reads, result,
  }, ...kept.slice(0, KEPT_DERIVATIONS_PER_GRAPH - 1)])
  return result
}

function deriveBoundarySchemaFromNothing(
  graph: GraphDef,
  resolve: SchemaResolver,
  region: RegionContract | undefined,
  resolveInnerNode: (node: NodeData) => NodeSchema | undefined,
  untilConnected: boolean,
  regionInputMayBeAbsent: boolean,
): DeriveResult {
  const schemas = new WeakMap<NodeData, NodeSchema | undefined>()
  const resolveNode = (node: NodeData): NodeSchema | undefined => {
    if (!schemas.has(node)) schemas.set(node, resolveInnerNode(node))
    return schemas.get(node)
  }
  const diags: Diagnostic[] = []
  const unavailable = new Map<string, NonNullable<InputSpec['unavailable']>>()
  const knownTypes = new Map<string, TypeExpr>()
  let currentItem: BoundaryItem | undefined
  const fail = (code: string, msg: string, source?: NonNullable<InputSpec['unavailable']>['source'], choice?: NonNullable<InputSpec['unavailable']>['choice']): void => {
    const inactive = code === 'boundary.branchInactive' || code === 'boundary.slotDisconnected'
    const message = `[${graph.id}] ${msg}`
    if (currentItem !== undefined && (unavailable.get(currentItem.id) === undefined || unavailable.get(currentItem.id)?.inactive === true)) {
      unavailable.set(currentItem.id, { code, message, ...(inactive ? { inactive: true } : {}), ...(source === undefined ? {} : { source }),
        ...(choice === undefined || (currentItem.alsoBinds?.length ?? 0) > 0 ? {} : { choice }) })
    }
    diags.push(diag(inactive ? 'info' : 'error', 'schema', code, message,
      currentItem === undefined ? undefined : { refs: [{ graphId: graph.id, portId: currentItem.id }] }))
  }
  let connectivityOf: ReturnType<typeof buildGraphConnectivity> | undefined
  let solved: ReturnType<typeof solveGraphTypes> | undefined

  if (!graph.boundary) {
    fail('boundary.missing', `graph definition has no boundary (root graphs cannot be instanced)`)
    return { diagnostics: diags }
  }

  const inputs = boundaryItems(graph.boundary, 'inputs').map((item): BoundaryItem => {
    currentItem = item
    const bindings = [item.binds, ...(item.alsoBinds ?? [])]
    if (bindings.every((binding) => binding.viaReroute === undefined)) return item
    const expanded = bindings.flatMap((binding): BoundaryBinding[] => {
      if (binding.viaReroute === undefined) return [binding]
      if (binding.kind === 'unbound') {
        if (graph.reroutes[binding.viaReroute] === undefined ||
            Object.values(graph.links).some((link) => 'reroute' in link.to && link.to.reroute === binding.viaReroute))
          fail('boundary.reroute', `boundary input '${item.id}' has an invalid or internally driven junction attachment`)
        return [binding]
      }
      const targets = rerouteInputTargets(graph, binding.viaReroute)
      if (binding.kind !== 'port' || !targets?.length ||
          !targets.some((target) => target.node === binding.node && portAddressKey(target.port) === portAddressKey(binding.port)) ||
          Object.values(graph.links).some((link) => 'reroute' in link.to && link.to.reroute === binding.viaReroute)) {
        fail('boundary.reroute', `boundary input '${item.id}' has an invalid or internally driven junction attachment`)
        return []
      }
      const { viaReroute: _via, ...authority } = binding
      return [authority, ...targets.filter((target) => target.node !== binding.node || portAddressKey(target.port) !== portAddressKey(binding.port))
        .map((target) => ({ kind: 'port' as const, ...target }))]
    })
    const { alsoBinds: _also, ...single } = item
    return { ...single, binds: expanded[0] ?? item.binds, ...(expanded.length > 1 ? { alsoBinds: expanded.slice(1) } : {}) }
  }).map((item): BoundaryItem => {
    if (!item.alsoBinds?.length) return item
    // A deleted destination keeps its authored binding, but cannot determine
    // the shared row's interface while another destination still accepts it.
    const bindings = [item.binds, ...item.alsoBinds]
    const remaining = bindings.filter((binding) => {
      if (binding.kind !== 'port' || binding.viaReroute !== undefined) return true
      const node = graph.nodes[binding.node]
      if (node === undefined) return false
      const schema = resolveNode(node)
      if (schema === undefined) return true
      const route = resolveBoundaryRoute(schema, binding, 'input', node.values, node.dynamic)
      return !route.ok || route.route.terminal.kind !== 'port' ||
        route.route.terminal.slot.unavailable?.code !== 'boundary.danglingNode'
    })
    if (remaining.length === 0 || remaining.length === bindings.length) return item
    if (!remaining.some((binding) => {
      if (binding.kind !== 'port') return false
      const node = graph.nodes[binding.node]
      const schema = node === undefined ? undefined : resolveNode(node)
      return schema !== undefined && elabInputsOf(elaborateInterface(schema, node!,
        (connectivityOf ??= buildGraphConnectivity(graph))(node!.id))).some((input) =>
        input.address.port === binding.port && input.kept === undefined)
    })) return item
    const { alsoBinds: _also, ...single } = item
    return { ...single, binds: remaining[0]!, ...(remaining.length > 1 ? { alsoBinds: remaining.slice(1) } : {}) }
  })
  const outputs = boundaryItems(graph.boundary, 'outputs').map((item): BoundaryItem => {
    currentItem = item
    if (item.binds.viaReroute === undefined) return item
    if (item.binds.kind === 'unbound') {
      if (rerouteBoundaryInput(graph, item.binds.viaReroute) === undefined &&
          rerouteOutputSource(graph, item.binds.viaReroute) === undefined)
        fail('boundary.reroute', `boundary output '${item.id}' has no value behind its junction attachment`)
      return item
    }
    const source = rerouteOutputSource(graph, item.binds.viaReroute)
    if (source === undefined) {
      fail('boundary.reroute', `boundary output '${item.id}' has no producing endpoint behind its junction attachment`)
      return item
    }
    return { ...item, binds: 'tap' in source
      ? { kind: 'widgetTap', ...source, viaReroute: item.binds.viaReroute }
      : { kind: 'port', ...source, viaReroute: item.binds.viaReroute } }
  })
  currentItem = undefined
  const def = { ...graph, boundary: mapBoundaryItems(graph.boundary, (_item, side, index) =>
    (side === 'inputs' ? inputs : outputs)[index]) }

  // An exposed choice is selected by each instance. Its stored
  // default is not a definition-wide constraint on the matching outputs.
  const forwardedSlots = new Set(inputs.flatMap((item) => [item.binds, ...(item.alsoBinds ?? [])]
    .flatMap((binding) => binding.kind === 'construct' ||
      (region === undefined && binding.kind === 'port' && !item.alsoBinds?.length)
      ? [JSON.stringify([binding.node, binding.port])] : [])))
  const forwardedSlot = (node: string, port: string): boolean => forwardedSlots.has(JSON.stringify([node, port]))
  const definitionTypes = () => solved ??= solveGraphTypes(def, resolve, {
    resolveNode, connectivityOf: connectivityOf ??= buildGraphConnectivity(graph), unboundSlot: forwardedSlot,
  })

  const items: BodyRow[] = []
  const seenIds = new Set<string>()
  const boundaryFields = new Map<BoundaryItem, Pick<InputSpec, 'displayName' | 'sharedKind' | 'recordSelectionSource'>>()
  const routeCache = new WeakMap<object, Partial<Record<'input' | 'output', { node: NodeData; route: BoundaryRoute }>>>()
  const inactiveBindings = new WeakSet<object>()
  const slotTypeBindings = new WeakMap<NodeData, { readonly bindings: ReadonlyMap<string, TypeExpr>; readonly choices: Readonly<Record<string, string>> }>()

  /** Elaborate the requested route's selections without retaining replaced scopes. */
  const typeBindingsFor = (node: NodeData, route?: BoundaryRoute): ReadonlyMap<string, TypeExpr> => {
    const schema = resolveNode(node)
    let active = slotTypeBindings.get(node)
    if (active === undefined) {
      const bindings = new Map<string, TypeExpr>()
      const elaborated = schema === undefined ? undefined :
        elaborateInterface(schema, node, (connectivityOf ??= buildGraphConnectivity(graph))(node.id))
      for (const item of elaborated === undefined ? [] : elabInputsOf(elaborated)) {
        const origin = item.origin
        if (origin.kind !== 'slot' || origin.typeTemplateId === undefined || forwardedSlot(node.id, item.address.port)) continue
        const variant = origin.variants?.find((candidate) => candidate.key === origin.selected)
        if (variant !== undefined) bindings.set(origin.typeTemplateId, variant.type)
      }
      active = { bindings, choices: elaborated?.choices ?? {} }
      slotTypeBindings.set(node, active)
      if (elaborated !== undefined) {
        // Project every bound row together; retain boundary fields, not the inner interface.
        const inputs = elabInputsOf(elaborated)
        const outputs = elabOutputsOf(elaborated)
        for (const side of ['inputs', 'outputs'] as const) for (const item of boundaryItems(def.boundary, side)) {
          const binding = item.binds
          if (!isNodeBoundaryBinding(binding) || binding.node !== node.id || binding.kind === 'construct') continue
          const port = binding.kind === 'widgetTap' ? binding.tap : binding.port
          const input = side === 'inputs' || binding.kind === 'widgetTap'
            ? inputs.find((input) => input.spec.id === port) : undefined
          const displayName = input?.spec.displayName ?? (side === 'outputs' && binding.kind !== 'widgetTap'
            ? outputs.find((output) => output.spec.id === port)?.spec.displayName : undefined)
          const origin = input?.origin
          boundaryFields.set(item, {
            ...(displayName === undefined ? {} : { displayName }),
            ...(input?.recordSelectionSource === undefined ? {} : { recordSelectionSource: input.recordSelectionSource }),
            ...(origin?.kind !== 'slot' || origin.variants === undefined ? {} : { sharedKind: {
              graphId: def.id, nodeId: node.id, construct: origin.construct,
              variants: origin.variants, ...(origin.selected === undefined ? {} : { selected: origin.selected }),
            } }),
          })
        }
      }
    }
    if (route === undefined || route.hops.length === 0 || schema === undefined ||
        !allRowsOf(schema.body).some((row) => row.kind === 'typeChoice' && row.typeVariable !== undefined)) return active.bindings
    const choices = Object.fromEntries(route.hops.flatMap((hop) => {
      if (hop.kind === 'slotVariant') return [[hop.constructPath, hop.key]]
      if (hop.kind === 'slot') {
        const selected = active.choices[hop.constructPath] ?? node.dynamic?.[hop.constructPath]?.selected ?? hop.spec.default
        return selected === undefined ? [] : [[hop.constructPath, selected]]
      }
      if (hop.kind !== 'combo') return []
      const selected = active.choices[hop.constructPath] ?? node.dynamic?.[hop.constructPath]?.selected ?? hop.spec.default
      const option = selected !== undefined && hop.options.includes(selected) ? selected : hop.options[0]
      return option === undefined ? [] : [[hop.constructPath, option]]
    }))
    if (Object.entries(choices).every(([path, selected]) => active.choices[path] === selected)) return active.bindings
    const bindings = new Map<string, TypeExpr>()
    const hypothetical = schema === undefined ? undefined : elaborateInterface(schema, {
      ...node,
      dynamic: { ...node.dynamic, ...Object.fromEntries(Object.entries(choices).map(([port, selected]) =>
        [port, { ...node.dynamic?.[port], selected }])) },
    }, (connectivityOf ??= buildGraphConnectivity(graph))(node.id), { hypotheticalChoices: choices })
    for (const item of hypothetical === undefined ? [] : elabInputsOf(hypothetical)) {
      const origin = item.origin
      if (origin.kind !== 'slot' || origin.typeTemplateId === undefined || forwardedSlot(node.id, item.address.port)) continue
      const variant = origin.variants?.find((candidate) => candidate.key === origin.selected)
      if (variant !== undefined) bindings.set(origin.typeTemplateId, variant.type)
    }
    return bindings
  }

  const checkId = (item: BoundaryItem): boolean => {
    if (seenIds.has(item.id)) {
      fail('boundary.duplicateId', `duplicate boundary id '${item.id}'`)
      return false
    }
    seenIds.add(item.id)
    return true
  }

  /** Link existence on an inner node's input, by flattened id. */
  const isInternallyConnected = (b: RouteBoundaryBinding, port: string): boolean => {
    const key = portAddressKey(port)
    for (const link of Object.values(def.links)) {
      if (isPortEndpoint(link.to) && link.to.node === b.node && portAddressKey(link.to.port) === key) return true
    }
    for (const net of Object.values(def.nets)) {
      if (net.sinks.some((s) => s.node === b.node && portAddressKey(s.port) === key)) return true
    }
    return false
  }

  /**
   * Resolve schema + route for one binding; undefined = failed, with one
   * diagnostic. Inactive routes still resolve so item-level fan-out checks
   * can reject malformed rows before the final inert row is substituted.
   * A port binding names a single row; a construct binding names a whole
   * group, choice, type choice or described row.
   */
  const routeForBinding = (
    binds: BoundaryBinding,
    describe: string,
    expectedSide: 'input' | 'output',
  ): { node: NodeData; route: BoundaryRoute } | undefined => {
    if (!isNodeBoundaryBinding(binds)) return undefined
    const cached = routeCache.get(binds)?.[expectedSide]
    if (cached != null) return cached
    const node = def.nodes[binds.node]
    if (!node) {
      fail('boundary.danglingNode', `${describe} binds missing node '${binds.node}'`, {
        graphId: graph.id, nodeId: binds.node, portId: currentItem!.id, direction: expectedSide,
      })
      return undefined
    }
    const schema = resolveNode(node)
    if (!schema) {
      fail('boundary.unresolvedSchema', `${describe} binds node '${node.id}' of unresolvable type '${node.type}'`)
      return undefined
    }
    if (binds.kind === 'widgetTap') {
      fail('boundary.tapSide', `${describe} uses an output-only widget tap binding`)
      return undefined
    }
    typeBindingsFor(node)
    const result = resolveBoundaryRoute(schema, binds, expectedSide, node.values, node.dynamic, slotTypeBindings.get(node)?.choices)
    if (!result.ok) {
      fail(result.code, `${describe}: ${result.message}`, { graphId: graph.id, nodeId: node.id })
      return undefined
    }
    const route = result.route
    if (route.terminal.kind === 'port') {
      if (currentItem !== undefined && !knownTypes.has(currentItem.id)) knownTypes.set(currentItem.id, freshenType(route.terminal.slot.type, binds.node, typeBindingsFor(node, route)))
      if (route.terminal.slot.unavailable !== undefined) {
        fail(route.terminal.slot.unavailable.code, `${describe}: ${route.terminal.slot.unavailable.message}`, route.terminal.slot.unavailable.source, route.terminal.slot.unavailable.choice)
        if (!route.terminal.slot.unavailable.inactive || route.terminal.slot.unavailable.construct === true) return undefined
        inactiveBindings.add(binds)
      }
    }
    if (binds.kind === 'port' && route.terminal.kind !== 'port') {
      fail('boundary.familyBind', `${describe} binds '${binds.port}', which is a group, a choice, a type choice or a described row; a whole construct is shown with a construct binding`)
      return undefined
    }
    if (binds.kind === 'construct' && route.terminal.kind === 'port') {
      fail('boundary.notAConstruct', `${describe} shows '${binds.port}' whole, but it is a single row; a single row is shown with a port binding`)
      return undefined
    }
    for (const hop of route.hops) {
      if (hop.kind === 'combo') {
        const stored = node.dynamic?.[hop.constructPath]?.selected
        const active = stored ?? hop.spec.default ?? (hop.spec.required ? hop.spec.options[0]?.key : undefined)
        if (active === undefined || !hop.options.includes(active)) {
          inactiveBindings.add(binds)
          const option = hop.spec.options.find((option) => option.key === active)
          fail('boundary.branchInactive', `${describe}: '${binds.port}' is not a row of the chosen option of '${hop.constructPath}'; the chosen option is '${active ?? ''}'`, undefined,
            option === undefined || typeof hop.spec.displayName === 'object' ? undefined : {
              node: node.title ?? schema.displayName,
              field: hop.spec.displayName ?? hop.spec.id.replaceAll('_', ' '),
              option: option.label ?? option.key,
            })
        }
      } else if (hop.kind === 'slotVariant') {
        const active = node.dynamic?.[hop.constructPath]?.selected
        if (active !== hop.key) {
          inactiveBindings.add(binds)
          fail('boundary.branchInactive', `${describe}: variant '${hop.key}' of '${hop.constructPath}' is not chosen; the chosen variant is '${active ?? ''}'`)
        }
      } else if (hop.kind === 'slot' && hop.spec.variants === undefined && !isInternallyConnected(binds, hop.constructPath)) {
        inactiveBindings.add(binds)
        fail('boundary.slotDisconnected', `${describe} binds '${binds.port}' beneath type choice '${hop.constructPath}', which is not connected inside the definition`)
      } else if (hop.kind === 'member' && !(node.dynamic?.[hop.familyPath]?.members ?? []).includes(hop.member) &&
          typeof hop.spec.grows !== 'object') {
        fail('boundary.memberMissing', `${describe}: member '${hop.member}' of group '${hop.familyPath}' is not stored on the node`, { graphId: graph.id, nodeId: node.id })
        return undefined
      }
    }
    const resolved = { node, route }
    routeCache.set(binds, { ...routeCache.get(binds), [expectedSide]: resolved })
    return resolved
  }

  /** Resolve schema + route for one item's PRIMARY binding. */
  const routeFor = (item: BoundaryItem, side: 'input' | 'output'): { node: NodeData; route: BoundaryRoute } | undefined =>
    routeForBinding(item.binds, `boundary ${side} '${item.id}'`, side)

  /** Fan-out duplicate key: full target address (node, port). */
  const targetKeyOf = (b: RouteBoundaryBinding): string => JSON.stringify([b.node, b.port])

  const displayNameOf = (
    item: BoundaryItem,
    inner: InputSpec | OutputSpec,
    drawn?: string,
  ): { displayName: string } => ({
    displayName: item.displayName ?? drawn ?? inner.displayName ?? generatedBoundaryLabel(item),
  })

  // One owner per construct: a construct shown whole owns every row in it.
  const constructOwners: { readonly node: string; readonly path: string; readonly item: string }[] = []
  const shownRows = new Map<string, string>()
  const everyItem = [...boundaryItems(def.boundary, 'inputs'), ...boundaryItems(def.boundary, 'outputs')]
  // Visit every target before deriving from the primary. An inactive target
  // must not hide a broken route later in the same fan-out.
  for (const side of ['inputs', 'outputs'] as const) for (const item of boundaryItems(def.boundary, side)) {
    currentItem = item
    for (const binding of [item.binds, ...(item.alsoBinds ?? [])]) {
      if (binding.kind === 'port' || binding.kind === 'construct') routeForBinding(binding, `boundary ${side === 'inputs' ? 'input' : 'output'} '${item.id}'`, side === 'inputs' ? 'input' : 'output')
    }
  }
  for (const item of everyItem) {
    currentItem = item
    for (const binding of [item.binds, ...(item.alsoBinds ?? [])]) {
      if ((binding.kind === 'port' || binding.kind === 'construct') && !shownRows.has(JSON.stringify([binding.node, binding.port]))) shownRows.set(JSON.stringify([binding.node, binding.port]), item.id)
      if (binding.kind !== 'construct') continue
      const owner = constructOwners.find((other) => other.node === binding.node && other.path === binding.port)
      if (owner !== undefined) {
        fail('boundary.constructConflict', `boundary items '${owner.item}' and '${item.id}' both show '${binding.port}' whole`)
        unavailable.set(owner.item, unavailable.get(item.id)!)
      }
      else constructOwners.push({ node: binding.node, path: binding.port, item: item.id })
    }
  }
  for (const item of everyItem) {
    currentItem = item
    for (const binding of [item.binds, ...(item.alsoBinds ?? [])]) {
      if (binding.kind !== 'port' && binding.kind !== 'construct') continue
      const owner = constructOwners.find((other) => other.node === binding.node && other.item !== item.id && binding.port.startsWith(`${other.path}.`))
      if (owner !== undefined) {
        fail('boundary.constructOwned', `boundary item '${item.id}' shows '${binding.port}', which is already shown through '${owner.item}'`)
        unavailable.set(owner.item, unavailable.get(item.id)!)
      }
    }
  }
  currentItem = undefined

  const exposedPathOf = (node: string, path: string): string | undefined => {
    const exact = shownRows.get(JSON.stringify([node, path]))
    if (exact !== undefined) return exact
    const owner = constructOwners.find((candidate) => candidate.node === node && path.startsWith(`${candidate.path}.`))
    return owner === undefined ? undefined : owner.item + path.slice(owner.path.length)
  }

  /**
   * The row a subgraph node shows for a whole construct: the inner row with
   * its types named by its inner node, its fields starting where the
   * definition holds them, a group's members past the definition's own, and
   * the inner node's scope for its formulas.
   */
  const constructRow = (item: BoundaryItem, side: 'input' | 'output'): BodyRow | undefined => {
    const binds = item.binds as ConstructBoundaryBinding
    const resolved = routeFor(item, side)
    if (!resolved) return undefined
    const { node, route } = resolved
    const row = constructRowOf(route)!
    if (region !== undefined && !(region.kind === 'repeat' && side === 'input' && row.kind === 'group')) {
      fail('boundary.constructRegion', 'a repeated region supports whole input groups only on Repeat')
      return undefined
    }
    if (side === 'output' && holdsInput([row])) {
      fail('boundary.sideMismatch', `boundary output '${item.id}' shows '${binds.port}', which holds a field or an input; it belongs among the inputs`)
      return undefined
    }
    const path = binds.port as string
    const prefix = path.slice(0, path.length - row.id.length)
    const groupTargets = row.kind === 'group' ? [{ row, node, path }] : []
    for (const [index, other] of (item.alsoBinds ?? []).entries()) {
      const describe = `boundary input '${item.id}' fan-out target [${index}]`
      if (other.kind !== 'construct') {
        fail('boundary.fanoutKind', `${describe} must be a construct like the row it shares`)
        return undefined
      }
      const target = routeForBinding(other, describe, side)
      if (!target) return undefined
      const otherRow = constructRowOf(target.route)
      if (otherRow === undefined || constructShapeKey(otherRow) !== constructShapeKey(row)) {
        fail('boundary.constructShapeMismatch', `${describe}: '${other.port}' does not have the same rows, options, keys and growth as '${binds.port}'`)
        return undefined
      }
      if (otherRow.kind === 'group') groupTargets.push({ row: otherRow, node: target.node, path: other.port as string })
    }
    let derived: BodyRow = withStoredDefaults(freshenRow(row, binds.node, typeBindingsFor(node, route)), prefix, node)
    if (derived.kind === 'group' && row.kind === 'group') {
      const occupied = groupTargets.map((target) => ({
        row: target.row,
        members: interiorMembersOf(target.row, target.node, target.path, graph).members,
      }))
      const usedNames = new Set(occupied.flatMap((target) => target.members))
      const keys = derived.keys.kind === 'named'
        ? { kind: 'named' as const, names: derived.keys.names.filter((name) => !usedNames.has(name)) } : derived.keys
      const remaining = Math.min(...occupied.map((target) => memberLimitOf(target.row) - target.members.length),
        keys.kind === 'named' ? keys.names.length : Infinity)
      const minimum = Math.max(0, ...occupied.map((target) => target.row.minMembers - target.members.length))
      if (remaining < minimum) {
        fail('boundary.familyOverCap', `boundary ${side} '${item.id}': its targets have ${remaining} common remaining member slots but require at least ${minimum}`)
        return undefined
      }
      const count = Math.max(...occupied.map((target) => (target.row.interiorMembers ?? 0) + target.members.length))
      derived = {
        ...derived,
        keys,
        minMembers: minimum,
        // Only a declared maximum is carried: it is the number a header shows.
        ...(row.maxMembers !== undefined ? { maxMembers: remaining } : {}),
        // Members inside count through every level: an outer face numbers on from all of them.
        ...(count > 0 ? { interiorMembers: count } : {}),
      }
    }
    return {
      ...derived,
      id: item.id,
      ...(item.displayName !== undefined ? { displayName: item.displayName } : {}),
      ...(item.tooltip !== undefined ? { tooltip: item.tooltip } : {}),
      ...outerScopesOf(row, binds, node, path, item.id),
    } as BodyRow
  }

  /** A lookup argument wired inside the definition is not known, so its name reads nothing. */
  const unwired = (scope: OuterScope): OuterScope => ({
    ...scope,
    frames: scope.frames.map((frame) => ({
      rows: frame.rows,
      names: Object.fromEntries(Object.entries(frame.names).filter(([, meaning]) => !('linked' in meaning && meaning.linked === true))),
    })),
  })

  const sources = new WeakMap<NodeData, OuterSource>()
  const sourceOf = (node: NodeData): OuterSource => {
    let source = sources.get(node)
    if (source === undefined) {
      const schemas = Object.fromEntries(Object.values(graph.nodes).flatMap((inner) => {
        const schema = resolveNode(inner)
        return schema === undefined ? [] : [[inner.id, schema]]
      }))
      source = { graph, node, schemas }
      sources.set(node, source)
    }
    return source
  }

  const carriedSources = new WeakMap<NodeData, WeakMap<OuterSource, OuterSource>>()
  /**
   * What each name in the scopes around an inner row means on the subgraph
   * node: the subgraph row that shows it, else the definition's value. On an
   * inner subgraph node's field that already carries such a scope, its names
   * are carried out one more level.
   */
  const outerScopeOf = (binds: RouteBoundaryBinding, node: NodeData, path: string, shownAs: string, carried?: OuterScope): OuterScope => {
    const meaningOf = (flat: string): OuterName | undefined => {
      const shown = flat === path ? shownAs : exposedPathOf(binds.node, flat)
      if (shown !== undefined) return { row: shown }
      return { source: sourceOf(node), path: flat }
    }
    if (carried !== undefined) {
      let sourcesForNode = carriedSources.get(node)
      if (sourcesForNode === undefined) carriedSources.set(node, sourcesForNode = new WeakMap())
      const carrySource = (source: OuterSource): OuterSource => {
        let outer = sourcesForNode.get(source)
        if (outer === undefined) {
          outer = { ...source, parent: source.parent === undefined ? sourceOf(node) : carrySource(source.parent) }
          sourcesForNode.set(source, outer)
        }
        return outer
      }
      return {
        ...carried,
        frames: carried.frames.map((frame) => {
          const names: Record<string, OuterName> = {}
          for (const [name, meaning] of Object.entries(frame.names)) {
            const outer = 'row' in meaning ? meaningOf(meaning.row)
              : 'source' in meaning ? { ...meaning, source: carrySource(meaning.source) } : meaning
            if (outer !== undefined) names[name] = outer
          }
          return { rows: frame.rows, names }
        }),
      }
    }
    const schema = resolveNode(node)!
    const frames = scopesAround(schema.body, path).map((frame) => {
      const names: Record<string, OuterName> = {}
      for (const name of framesNamesOf([frame.rows]).names.keys()) {
        const flat = frame.prefix + name
        const meaning = meaningOf(flat)
        if (meaning !== undefined) names[name] = meaning
      }
      return { rows: frame.rows, names }
    })
    return { frames, nodeType: schema.type }
  }

  const outerScopesOf = (row: Pick<InputSpec, 'outer' | 'visibleWhen'>, binds: RouteBoundaryBinding, node: NodeData, path: string, shownAs: string) => ({
    outer: outerScopeOf(binds, node, path, shownAs, row.outer),
    ...(row.visibleWhen !== undefined ? { visibleWhen: row.visibleWhen.map((condition) => ({
      ...condition, scope: outerScopeOf(binds, node, path, shownAs, condition.scope),
    })) } : {}),
  })

  /** The row's own help text wins over the inner row's tooltip. */
  const tooltipOf = (item: BoundaryItem, inner?: InputSpec | OutputSpec): { tooltip?: string } => {
    const tooltip = item.tooltip ?? inner?.tooltip
    return tooltip !== undefined ? { tooltip } : {}
  }

  /**
   * The promoted field's range on the instance: the inner range narrowed by
   * the row's limits. A stored limit outside the inner range (the inner
   * field changed since) is a problem on the row and is held to the inner
   * range, so a limit never widens it.
   */
  const narrowedRange = (item: BoundaryItem, inner: InputSpec): { min?: number; max?: number } | undefined => {
    if (item.limits === undefined) return undefined
    const range = numberFieldRange(inner)
    if (range === undefined) {
      diags.push(diag('warning', 'schema', 'boundary.limitsNotNumber', `[${def.id}] boundary input '${item.id}' has limits, but the field it goes to is no longer a number. Remove the limits.`, { refs: [{ graphId: def.id, portId: item.id }] }))
      return undefined
    }
    const within = (value: number): number => Math.min(range.max ?? value, Math.max(range.min ?? value, value))
    const min = item.limits.min === undefined ? range.min : within(item.limits.min)
    const max = item.limits.max === undefined ? range.max : within(item.limits.max)
    if ((item.limits.min !== undefined && min !== item.limits.min) || (item.limits.max !== undefined && max !== item.limits.max)) {
      const inside = `${range.min ?? 'no lowest'} to ${range.max ?? 'no highest'}`
      diags.push(diag('warning', 'schema', 'boundary.limitsOutside', `[${def.id}] boundary input '${item.id}' has limits outside the range of the field it goes to, which is now ${inside}. Set limits inside that range.`, { refs: [{ graphId: def.id, portId: item.id }] }))
    }
    return { ...(min !== undefined ? { min } : {}), ...(max !== undefined ? { max } : {}) }
  }

  for (const item of boundaryItems(def.boundary, 'inputs')) {
    currentItem = item
    if (!checkId(item)) continue
    if (unavailable.has(item.id) && !unavailable.get(item.id)!.inactive) continue
    if (item.binds.kind === 'construct') {
      const row = constructRow(item, 'input')
      if (row !== undefined) items.push(row)
      continue
    }
    if (item.binds.kind === 'unbound') {
      items.push({ kind: 'input', id: item.id, ...(item.displayName !== undefined ? { displayName: item.displayName } : {}), ...tooltipOf(item), type: item.binds.type, optional: true })
      continue
    }
    if (item.binds.kind === 'widgetTap') {
      fail('boundary.tapSide', `boundary input '${item.id}' uses an output-only widget tap binding`)
      continue
    }
    const resolved = routeFor(item, 'input')
    if (!resolved) continue
    const { node, route } = resolved
    if (route.side !== 'input') {
      fail('boundary.sideMismatch', `boundary input '${item.id}' binds an OUTPUT port '${item.binds.port}'`)
      continue
    }
    if (route.terminal.kind !== 'port') continue
    const constructRoute = resolveBoundaryRoute(resolveNode(node)!, { kind: 'construct', node: item.binds.node, port: item.binds.port }, 'input', node.values, node.dynamic)
    const slot = constructRoute.ok ? constructRowOf(constructRoute.route) : undefined
    if (!item.alsoBinds?.length && slot?.kind === 'typeChoice' && slot.variants !== undefined && slot.variants.length > 1) {
      const selected = node.dynamic?.[item.binds.port]?.selected ?? slot.default
      const fresh = freshenRow(slot, item.binds.node, typeBindingsFor(node, route))
      // A region's outside list can differ from the type its body receives.
      // Its outputs use the body's selected type, not the lifted input type.
      const { typeVariable, ...pin } = fresh
      items.push({
        ...pin, ...(region === undefined && typeVariable !== undefined ? { typeVariable } : {}), id: item.id, rows: [],
        variants: fresh.variants!.map((variant) => ({ ...variant, rows: [] })),
        ...(selected !== undefined ? { default: selected } : {}),
        ...displayNameOf(item, route.terminal.slot as InputSpec, boundaryFields.get(item)?.displayName),
        ...(item.tooltip !== undefined ? { tooltip: item.tooltip } : {}),
      })
      continue
    }
    const inner = route.terminal.slot as InputSpec
    const fields = boundaryFields.get(item)
    const sharedKind = inner.sharedKind ?? fields?.sharedKind
    const promoted = (item.promoted === true || inner.secret === true) && inner.widget !== undefined
    const primaryType = inner.type.kind === 'concrete' ? inner.type :
      definitionTypes().portTypeOf(node.id, 'input', item.binds.port, true) ??
        freshenType(inner.type, item.binds.node, typeBindingsFor(node, route))
    const shared = item.alsoBinds?.length ? definitionTypes().fanTypeOf(item.id, primaryType.kind === 'variable') : undefined
    // Fan-out: the primary binding supplies the widget;
    // each additional target must resolve structurally (errors skip the
    // item) and should accept the derived type (advisory warning only -
    // documents are never rejected on type grounds). The boundary input is
    // satisfiable without a connection only when EVERY target is (each
    // falls back to its own stored value or optionality).
    // A secret's widget stores a name, not proof that a credential is set.
    let satisfiable = inner.optional || (inner.secret !== true && inner.widget !== undefined)
    // The subgraph input takes a whole list only when every target does;
    // one single-value target would receive the list unmapped.
    let acceptsList = inner.acceptsList
    let fanoutOk = true
    if (item.alsoBinds !== undefined) {
      const seenTargets = new Set<string>([targetKeyOf(item.binds)])
      for (const [i, b] of item.alsoBinds.entries()) {
        const describe = `boundary input '${item.id}' fan-out target [${i}]`
        if (b.kind !== 'port') {
          fail('boundary.fanoutKind', `${describe} must be kind 'port'`)
          fanoutOk = false
          continue
        }
        const key = targetKeyOf(b)
        if (seenTargets.has(key)) {
          fail('boundary.duplicateBind', `${describe} repeats target '${b.node}/${b.port}'`)
          fanoutOk = false
          continue
        }
        seenTargets.add(key)
        const r = routeForBinding(b, describe, 'input')
        if (!r) {
          fanoutOk = false
          continue
        }
        if (r.route.side !== 'input') {
          fail('boundary.sideMismatch', `${describe} binds an OUTPUT port '${b.port}'`)
          fanoutOk = false
          continue
        }
        if (r.route.terminal.kind !== 'port') continue
        const targetSlot = r.route.terminal.slot as InputSpec
        if (!typesCompatible(primaryType, freshenType(targetSlot.type, b.node, typeBindingsFor(r.node, r.route)))) {
          diags.push(diag('warning', 'schema', 'boundary.fanoutTypeMismatch', `[${def.id}] boundary input '${item.id}' fan-out target '${b.node}/${b.port}' does not accept the boundary type`))
        }
        if (targetSlot.secret !== inner.secret) {
          fail('boundary.secretFanout', `${describe} cannot share a secret-name row with an ordinary input`)
          fanoutOk = false
        }
        if (!(targetSlot.optional || (targetSlot.secret !== true && targetSlot.widget !== undefined))) satisfiable = false
        if (targetSlot.acceptsList !== acceptsList) acceptsList = undefined
      }
    }
    if (!fanoutOk) continue
    const inheritedOptions = inner.widget?.editableOptions ? node.dynamic?.[item.binds.port]?.options : undefined
    const recordSelectionSource = promoted
      ? fields?.recordSelectionSource : undefined
    const narrowed = promoted ? narrowedRange(item, inner) : undefined
    const promotedWidget = promoted ? {
      ...inner.widget!,
      ...(inheritedOptions !== undefined || narrowed !== undefined
        ? { options: { ...inner.widget!.options, ...(inheritedOptions !== undefined ? { options: inheritedOptions } : {}), ...narrowed } }
        : {}),
      ...(Object.hasOwn(node.values, item.binds.port as string)
        ? { default: node.values[item.binds.port as string] }
        : {}),
      ...(Object.hasOwn(node.controllers ?? {}, item.binds.port as string)
        ? { controllerInitial: node.controllers![item.binds.port as string] }
        : {}),
    } : undefined
    // An automatic field the definition stores nothing for stays automatic on
    // the subgraph node; a stored value is the row's default instead.
    const automatic = promoted && !Object.hasOwn(node.values, item.binds.port as string) ? inner.automatic : undefined
    const { widget: _widget, forceInput: _forceInput, acceptsList: _acceptsList, automatic: _automatic, unavailable: _unavailable,
      lookupScope: _lookupScope, section: _section, adjacentTo: _adjacentTo, labelFormula: _labelFormula, ...inherited } = inner
    items.push({
      ...inherited,
      id: item.id,
      ...(sharedKind === undefined ? {} : { sharedKind }),
      // An unlabelled row reads as its pin reads on the inner node: `a`, not its path `values.a`.
      ...displayNameOf(item, inner, fields?.displayName),
      ...tooltipOf(item, inner),
      ...(item.displayName === undefined && inner.labelFormula !== undefined ? { labelFormula: inner.labelFormula } : {}),
      ...outerScopesOf(inner, item.binds as RouteBoundaryBinding, node, item.binds.port as string, item.id),
      type: shared !== undefined && (shared.kind !== 'variable' || primaryType.kind === 'variable') ? shared : primaryType,
      // Ordinary widgets provide a fallback; secret names retain requiredness.
      optional: satisfiable,
      ...(acceptsList ? { acceptsList } : {}),
      ...(promoted && inner.socketless === true ? { socketless: true as const } : {}),
      ...(inner.secret === true ? { secret: true as const } : {}),
      ...(promotedWidget !== undefined
        ? { widget: promotedWidget }
        : inner.widget !== undefined
          ? { forceInput: true }
          : {}),
      ...(recordSelectionSource !== undefined ? { recordSelectionSource } : {}),
      ...(inner.lazy !== undefined ? { lazy: inner.lazy } : {}),
      ...(automatic !== undefined ? { automatic } : {}),
      ...(promotedWidget?.looked !== undefined || automatic !== undefined
        ? { lookupScope: unwired(outerScopeOf(item.binds as RouteBoundaryBinding, node, item.binds.port as string, item.id, inner.lookupScope)) }
        : {}),
    })
  }

  for (const item of boundaryItems(def.boundary, 'outputs')) {
    currentItem = item
    if (!checkId(item)) continue
    if (unavailable.has(item.id) && !unavailable.get(item.id)!.inactive) continue
    if (item.binds.kind === 'construct') {
      if (item.alsoBinds !== undefined) {
        fail('boundary.fanoutOnOutput', `boundary output '${item.id}': 'alsoBinds' is invalid on outputs (an output has exactly one source)`)
        continue
      }
      const row = constructRow(item, 'output')
      if (row !== undefined) items.push(row)
      continue
    }
    if (item.binds.kind === 'unbound') {
      const fromInput = item.binds.fromInput ?? (item.binds.viaReroute === undefined
        ? undefined : rerouteBoundaryInput(graph, item.binds.viaReroute)?.id)
      const input = fromInput === undefined ? undefined : items.find((row) => row.kind === 'input' && row.id === fromInput)
      if (item.binds.fromInput !== undefined && input?.kind !== 'input') {
        fail('boundary.missingInput', `boundary output '${item.id}' passes through a missing input '${item.binds.fromInput}'`)
        continue
      }
      items.push({ kind: 'output', id: item.id, ...(item.displayName !== undefined ? { displayName: item.displayName } : {}), ...tooltipOf(item), type: input?.kind === 'input' ? input.type : item.binds.type,
        ...(fromInput === undefined && item.binds.viaReroute === undefined &&
          !(region?.kind === 'repeat' && region.outputRoles?.[item.id]?.kind === 'state') ? { unavailable: {
          code: 'boundary.outputUnbound', inactive: true as const,
          message: `[${def.id}] Output '${item.displayName ?? item.id}' has no inside wire supplying a value. Connect an inside wire or remove the output.`,
        } } : {}),
      })
      continue
    }
    if (item.alsoBinds !== undefined) {
      fail('boundary.fanoutOnOutput', `boundary output '${item.id}': 'alsoBinds' is invalid on outputs (an output has exactly one source)`)
      continue
    }
    if (item.binds.kind === 'widgetTap') {
      const binding = item.binds
      const node = def.nodes[binding.node]
      if (node === undefined) {
        fail('boundary.danglingNode', `boundary output '${item.id}' binds missing node '${binding.node}'`, { graphId: graph.id, nodeId: binding.node })
        continue
      }
      const schema = resolveNode(node)
      if (schema === undefined) {
        fail('boundary.unresolvedSchema', `boundary output '${item.id}' binds node '${node.id}' of unresolvable type '${node.type}'`)
        continue
      }
      const resolvedTap = resolveWidgetTap(schema, node, binding.tap, (connectivityOf ??= buildGraphConnectivity(graph))(node.id))
      if (!resolvedTap.ok) {
        fail(
          resolvedTap.code,
          resolvedTap.code === 'boundary.tapUnsupported'
            ? `boundary output '${item.id}' must bind one widget-backed input`
            : `boundary output '${item.id}' widget tap '${binding.tap}' resolves to ${resolvedTap.code === 'boundary.tapMissing' ? 0 : 'multiple'} inputs`,
        )
        continue
      }
      const inner = resolvedTap.input
      const bindings = typeBindingsFor(node)
      items.push({
        kind: 'output',
        id: item.id,
        ...displayNameOf(item, inner, boundaryFields.get(item)?.displayName),
        ...tooltipOf(item, inner),
        type: freshenType(inner.type, binding.node, bindings),
      })
      continue
    }
    const resolved = routeFor(item, 'output')
    if (!resolved) continue
    const { node, route } = resolved
    if (route.side !== 'output') {
      fail('boundary.sideMismatch', `boundary output '${item.id}' binds an INPUT port '${item.binds.port}'`)
      continue
    }
    if (route.terminal.kind !== 'port') continue
    const inner = route.terminal.slot as OutputSpec
    const { section: _section, labelFormula: _labelFormula, knownValue, represents, typeFromFirst, ...inherited } = inner
    const knownInput = knownValue === undefined ? undefined : exposedPathOf(node.id, knownValue.input)
    const firstGroup = typeFromFirst === undefined ? undefined : scopeRowsOf(resolveNode(node)!.body)
      .find((row) => row.kind === 'group' && row.id === typeFromFirst)
    const firstGroupPath = firstGroup?.kind !== 'group' ||
      interiorMembersOf(firstGroup, node, firstGroup.id, graph).members.length > 0
      ? undefined : exposedPathOf(node.id, firstGroup.id)
    const representedInput = represents === undefined ? undefined : exposedPathOf(node.id, represents.input)
    const applies = Object.entries(represents?.applies ?? {}).flatMap(([path, values]) => {
      const shown = exposedPathOf(node.id, path)
      return shown === undefined ? [] : [[shown, values] as const]
    })
    // Solve the definition before projecting into its parent, never its own elaboration.
    const type = firstGroupPath !== undefined ? freshenType(inner.type, node.id, typeBindingsFor(node, route)) :
      inner.type.kind === 'concrete' ? inner.type : definitionTypes().portTypeOf(node.id, 'output', item.binds.port, true) ??
      freshenType(inner.type, item.binds.node, typeBindingsFor(node, route))
    items.push({
      ...inherited,
      id: item.id,
      ...displayNameOf(item, inner, boundaryFields.get(item)?.displayName),
      ...tooltipOf(item, inner),
      ...(item.displayName === undefined && inner.labelFormula !== undefined ? { labelFormula: inner.labelFormula } : {}),
      ...outerScopesOf(inner, item.binds as RouteBoundaryBinding, node, item.binds.port as string, item.id),
      type,
      ...(firstGroupPath !== undefined ? { typeFromFirst: firstGroupPath } : {}),
      ...(knownValue !== undefined && knownInput !== undefined ? { knownValue: {
        ...knownValue, input: knownInput,
        ...(knownValue.limits !== undefined ? { limits: Object.fromEntries(Object.entries(knownValue.limits).flatMap(([limit, path]) => {
          const shown = exposedPathOf(node.id, path)
          return shown === undefined ? [] : [[limit, shown]]
        })) } : {}),
      } } : {}),
      ...(represents !== undefined && representedInput !== undefined && applies.length === Object.keys(represents.applies ?? {}).length
        ? { represents: { ...represents, input: representedInput,
          ...(represents.applies !== undefined ? { applies: Object.fromEntries(applies) } : {}) } } : {}),
      ...(inner.isList !== undefined ? { isList: inner.isList } : {}),
      ...(inner.preview !== undefined ? { preview: inner.preview } : {}),
      // An output fed by one that may give nothing may give nothing too.
      ...(inner.optional === true ? { optional: true } : {}),
    })
  }

  currentItem = undefined
  // Unlabelled rows whose names would read the same on one side take a plain
  // number after the first: `a`, `a 2`. A typed label is kept as typed.
  for (const side of ['inputs', 'outputs'] as const) {
    const kind = side === 'inputs' ? 'input' : 'output'
    const sideItems = new Map(boundaryItems(def.boundary, side).map((item) => [item.id, item]))
    const used = new Set([...sideItems.values()].flatMap((item) => item.displayName !== undefined ? [item.displayName] : []))
    for (const [index, row] of items.entries()) {
      if (row.kind !== kind || sideItems.get(row.id)?.displayName !== undefined) continue
      const base = row.displayName ?? row.id
      let name = base
      for (let ordinal = 2; used.has(name); ordinal++) name = `${base} ${ordinal}`
      used.add(name)
      if (name !== base) items[index] = { ...row, displayName: name }
    }
  }
  // Output-node status: any active inner output node makes
  // the instance one (partial-execution scoping descends through instances).
  // Runtime capabilities aggregate the same way. Nested subgraphs compose
  // because inner instances resolve to derived schemas.
  let isOutputNode = false
  let emitsPreviews = false
  let mayExpandGraph = false
  for (const node of Object.values(def.nodes)) {
    const schema = resolveNode(node)
    if (schema?.isOutputNode && node.mode !== 'muted' && node.mode !== 'bypassed') isOutputNode = true
    if (schema?.emitsPreviews) emitsPreviews = true
    if (schema?.mayExpandGraph) mayExpandGraph = true
    if (isOutputNode && emitsPreviews && mayExpandGraph) break
    if (!schema && subgraphDefIdOf(node.type) === undefined) {
      diags.push(
        diag('warning', 'schema', 'boundary.innerUnresolved', `[${def.id}] inner node '${node.id}' type '${node.type}' is unresolvable; derived capabilities may be understated`),
      )
    }
  }

  let derivedItems = items
  if (region !== undefined) {
    const items = derivedItems
    if (!boundaryItems(def.boundary, 'outputs').some((output) => output.id !== region.continueOutput && output.id !== region.untilOutput) && !isOutputNode) {
      fail('doc.region.outputRequired', 'region requires an exported boundary output or a declared output node')
    }
    const elements = new Set(region.elementPorts ?? [])
    const state = new Set(region.statePorts ?? [])
    const outputRoles = region.outputRoles ?? {}
    const inputRoleLabels = regionBoundaryLabels(boundaryItems(def.boundary, 'inputs') ?? [], region, 'inputs')
    const outputRoleLabels = regionBoundaryLabels(boundaryItems(def.boundary, 'outputs') ?? [], region, 'outputs')
    const explicitInputLabels = new Set((boundaryItems(def.boundary, 'inputs') ?? []).filter((item) => item.displayName !== undefined).map((item) => item.id))
    const explicitOutputLabels = new Set((boundaryItems(def.boundary, 'outputs') ?? []).filter((item) => item.displayName !== undefined).map((item) => item.id))
    const stateInputTypes = new Map(
      items.flatMap((item) => item.kind === 'input' && state.has(item.id) ? [[item.id, item.type] as const] : []),
    )
    const projected: BodyRow[] = []
    for (const item of items) {
      if (item.kind === 'typeChoice' && item.variants !== undefined && elements.has(item.id)) {
        projected.push({ ...item, variants: item.variants.map((variant) => ({ ...variant,
          type: { kind: 'list' as const, element: variant.type },
        })) })
        continue
      }
      if (item.kind !== 'input' && item.kind !== 'output') {
        projected.push(item)
        continue
      }
      if (item.kind === 'input') {
        const roleLabel = inputRoleLabels.get(item.id)
        const named = region.kind === 'repeat' || explicitInputLabels.has(item.id) || roleLabel === undefined ? item : { ...item, displayName: roleLabel }
        if (elements.has(item.id)) {
          if (item.widget !== undefined) {
            fail('doc.region.elementPromoted', `region element input '${item.id}' cannot promote a scalar widget`)
          }
          projected.push({ ...named, type: { kind: 'list', element: item.type },
            ...(named.sharedKind === undefined ? {} : { sharedKind: { ...named.sharedKind,
              variants: named.sharedKind.variants.map((variant) => ({ ...variant,
                type: { kind: 'list' as const, element: variant.type } })),
            } }),
          })
        } else {
          // State and broadcast ports retain the ordinary boundary contract.
          projected.push(named)
        }
        continue
      }
      const sourceType: TypeExpr = item.isList === true ? { kind: 'list', element: item.type } : item.type
      if (item.id === region.continueOutput || item.id === region.untilOutput) {
        const severity = regionSourceMismatch(sourceType, { kind: 'concrete', name: 'BOOLEAN' })
        if (severity !== undefined) {
          diags.push(diag(severity, 'schema', 'doc.region.continueNotBoolean', `[${def.id}] region continue output '${item.id}' is not statically BOOLEAN`))
        }
        continue
      }
      const role = Object.hasOwn(outputRoles, item.id) ? outputRoles[item.id] : undefined
      const roleLabel = outputRoleLabels.get(item.id)
      const named = region.kind === 'repeat' || explicitOutputLabels.has(item.id) || roleLabel === undefined ? item : { ...item, displayName: roleLabel }
      if (role === undefined || role.kind === 'gather' || role.kind === 'compact') {
        if (canonicalTypeIdOf(sourceType) === undefined) {
          const roleName = role?.kind ?? 'gather'
          diags.push(diag('warning', 'schema', 'doc.region.gatherNonConcrete', `[${def.id}] region ${roleName} output '${item.id}' is not statically runtime-resolvable`))
        }
        const { isList: _isList, optional, ...withoutLegacyList } = named
        // Repeat keeps absent rounds inside the list; compact omits them.
        projected.push({ ...withoutLegacyList, type: { kind: 'list', element: sourceType },
          optional: regionInputMayBeAbsent || (region.kind !== 'repeat' && role?.kind !== 'compact' && optional === true),
        })
      } else if (role.kind === 'flatten') {
        // A template's list shape is checked after incoming occurrence types resolve.
        if (sourceType.kind !== 'list' && sourceType.kind !== 'variable') {
          fail('doc.region.flattenNonList', `region flatten output '${item.id}' requires a list-typed body output`)
        } else {
          if (canonicalTypeIdOf(sourceType) === undefined) {
            diags.push(diag('warning', 'schema', 'doc.region.flattenNonConcrete', `[${def.id}] region flatten output '${item.id}' is not statically runtime-resolvable`))
          }
          const { isList: _isList, ...withoutLegacyList } = named
          projected.push({ ...withoutLegacyList, type: sourceType })
        }
      } else if (role.kind === 'last') {
        if (canonicalTypeIdOf(sourceType) === undefined) {
          diags.push(diag('warning', 'schema', 'doc.region.lastNonConcrete', `[${def.id}] region last output '${item.id}' is not statically runtime-resolvable`))
        }
        const { isList: _isList, ...withoutLegacyList } = named
        projected.push({ ...withoutLegacyList, type: sourceType })
      } else {
        const carriedType = stateInputTypes.get(role.statePort)
        const severity = carriedType === undefined ? undefined : regionSourceMismatch(sourceType, carriedType)
        if (severity !== undefined) {
          const message = `[${def.id}] region state output '${item.id}' does not produce a value compatible with state input '${role.statePort}'`
          diags.push(diag(severity, 'schema', 'doc.region.stateTypeMismatch', message))
        }
        const { isList: _isList, ...withoutLegacyList } = named
        projected.push({ ...withoutLegacyList, type: carriedType ?? sourceType })
      }
    }
    if (region.kind === 'repeat' && region.countPort !== undefined) {
      projected.unshift({ kind: 'input', id: region.countPort, displayName: region.untilOutput === undefined && !untilConnected ? 'times' : 'at most',
        type: { kind: 'concrete', name: 'INT' }, optional: false,
        widget: { widgetType: 'INT', default: 2, options: { min: 0, step: 1, precision: 0 } },
      })
    } else if (region.kind === 'repeat' && elements.size > 1) {
      projected.unshift({ kind: 'input', id: '$lists', displayName: 'lists',
        type: { kind: 'concrete', name: 'COMBO' }, optional: true, socketless: true, sent: false,
        widget: { widgetType: 'COMBO', default: 'zip', options: { options: [
          { value: 'zip', label: 'side by side' },
          { value: 'cross', label: 'every combination' },
          { value: 'broadcast', label: 'repeat the last item' },
        ] } },
      })
    }
    derivedItems = projected
  }

  // An inactive fan-out target does not disable another target's live input.
  for (const item of boundaryItems(def.boundary, 'inputs')) {
    if (unavailable.get(item.id)?.inactive && [item.binds, ...(item.alsoBinds ?? [])].some((binding) =>
      routeCache.get(binding)?.input !== undefined && !inactiveBindings.has(binding))) unavailable.delete(item.id)
  }

  if (diags.some((d) => d.severity === 'error' && d.code !== 'doc.region.outputRequired'
    && (d.refs === undefined || d.code === 'boundary.duplicateId'))) return { diagnostics: diags }

  // A wildcard here is a neutral display pin, never an executable type.
  // Keep the source's type when it is still known (for example a missing member).
  const declaredRows = derivedItems
  derivedItems = derivedItems.filter((row) => !('id' in row && unavailable.has(row.id)))
  for (const item of everyItem) {
    const problem = unavailable.get(item.id)
    if (problem === undefined) continue
    const declared = declaredRows.find((row): row is InputSpec | OutputSpec =>
      (row.kind === 'input' || row.kind === 'output') && row.id === item.id)
    const row = {
      ...(problem.inactive && declared?.kind === 'input' ? declared : undefined),
      id: item.id,
      ...(item.displayName !== undefined ? { displayName: item.displayName } : {}),
      type: knownTypes.get(item.id) ?? { kind: 'wildcard' as const },
      unavailable: item.binds.kind === 'construct' ? { ...problem, construct: true as const } : problem,
    }
    derivedItems.push(boundaryItems(def.boundary, 'inputs').includes(item)
      ? { ...row, kind: 'input', optional: true, ...(!problem.inactive ? { sent: false } : {}) }
      : { ...row, kind: 'output' })
  }

  // A row's condition reads the instance's own inputs. One that no longer
  // reads (an input it names was removed) is a problem on the row, and the
  // row shows.
  const conditionScope = boundaryConditionScope({ body: derivedItems })
  const visibleScope: OuterScope = { frames: [{ rows: derivedItems, names: Object.fromEntries(
    [...conditionScope.names.keys()].map((name) => [name, { row: name }]),
  ) }] }
  for (const item of boundaryItems(def.boundary, 'inputs')) {
    const visible = item.visible
    if (visible === undefined) continue
    try {
      Formula.parse(visible.formula, conditionScope)
      derivedItems = derivedItems.map((row) => 'id' in row && row.id === item.id
        ? 'outer' in row
          ? { ...row, visibleWhen: [...(row.visibleWhen ?? []), { formula: visible.formula, scope: visibleScope }] }
          : { ...row, visible }
        : row)
    } catch (error) {
      if (!(error instanceof FormulaRefused)) throw error
      diags.push(diag('warning', 'schema', 'boundary.visibleBroken', `[${def.id}] boundary input '${item.id}' shows only when "${visible.formula}", which no longer reads: ${error.message}. The row shows until its "Show" is set again.`, { refs: [{ graphId: def.id, portId: item.id }] }))
    }
  }

  for (const entry of boundaryButtons(def.boundary)) {
    const node = def.nodes[entry.node]
    const schema = node === undefined ? undefined : resolveNode(node)
    const button = schema === undefined || node === undefined ? undefined
      : elaborateInterface(schema, node, buildGraphConnectivity(def)(node.id), { promoteGhosts: false }).items
        .find((row) => row.kind === 'button' && row.id === entry.button)
    const writes = button?.kind === 'button' ? buttonWriteFields(button.spec) : undefined
    const prefix = entry.button.includes('.') ? entry.button.slice(0, entry.button.lastIndexOf('.') + 1) : ''
    const shown = writes?.map((field) => exposedPathOf(entry.node, prefix + field))
    if (button?.kind !== 'button' || writes === undefined || shown?.some((field) => field === undefined)) {
      diags.push(diag('warning', 'schema', 'boundary.buttonUnavailable', `[${def.id}] button '${entry.id}' is unavailable: its declaration or a written field is no longer shown.`, { refs: [{ graphId: def.id, portId: entry.id }] }))
      continue
    }
    if (derivedItems.some((row) => 'id' in row && row.id === entry.id)) {
      diags.push(diag('error', 'schema', 'boundary.duplicateId', `[${def.id}] duplicate boundary row '${entry.id}'`))
      return { diagnostics: diags }
    }
    derivedItems.push({ ...button.spec, id: entry.id,
      promotedFrom: { node: entry.node, button: entry.button, writes: shown as string[] },
      outer: outerScopeOf({ kind: 'port', node: entry.node, port: entry.button as never }, node!, entry.button, entry.id, button.spec.outer),
    })
  }

  const body = arrangedBody(def.boundary?.body ?? [], derivedItems)
  const repeatRow = region?.kind === 'repeat'
    ? derivedItems.find((row) => 'id' in row && row.id === (region.countPort ?? '$lists')) : undefined
  if (repeatRow !== undefined) body.unshift(repeatRow)
  const schema: NodeSchema = {
    type: `#${def.id}`,
    displayName: def.name,
    category: 'subgraph',
    source: 'subgraph',
    body,
    isOutputNode,
    ...(emitsPreviews ? { emitsPreviews: true } : {}),
    ...(mayExpandGraph ? { mayExpandGraph: true } : {}),
  }
  return {
    ...(diags.some((d) => d.severity === 'error' && d.code === 'doc.region.outputRequired')
      ? { displaySchema: schema } : { schema }),
    diagnostics: diags,
  }
}

// ---------------------------------------------------------------------------
// Row settings: the inner field a boundary input shows, and what its
// condition may name
// ---------------------------------------------------------------------------

/** The inner input a boundary input's primary binding reaches, or undefined. */
export function boundaryInnerInput(def: GraphDef, item: BoundaryItem, resolve: SchemaResolver): InputSpec | undefined {
  if (item.binds.kind !== 'port') return undefined
  const node = def.nodes[item.binds.node]
  const schema = node === undefined ? undefined : resolve(node.type)
  if (schema === undefined) return undefined
  const route = resolveBoundaryRoute(schema, item.binds, 'input')
  return route.ok && route.route.terminal.kind === 'port' && route.route.terminal.slot.kind === 'input'
    ? route.route.terminal.slot
    : undefined
}

/** A number field's declared range: INT and FLOAT widgets only. */
export function numberFieldRange(input: InputSpec | undefined): { readonly min?: number; readonly max?: number } | undefined {
  const widget = input?.widget
  if (widget === undefined || !isNumberWidget(widget)) return undefined
  const bound = (value: unknown): number | undefined => typeof value === 'number' && Number.isFinite(value) ? value : undefined
  const min = bound(widget.options['min'])
  const max = bound(widget.options['max'])
  return { ...(min !== undefined ? { min } : {}), ...(max !== undefined ? { max } : {}) }
}

/**
 * A row's condition in plain words, naming inputs as the subgraph node shows
 * them and a dropdown's value by its label. Undefined when the formula does
 * not read or is beyond what words can say.
 */
export function boundaryConditionWords(schema: Pick<NodeSchema, 'body'>, formula: string): string | undefined {
  let parsed: Formula
  try {
    parsed = Formula.parse(formula, boundaryConditionScope(schema))
  } catch (error) {
    if (error instanceof FormulaRefused) return undefined
    throw error
  }
  const specOf = (name: string) => inputsOf(schema as NodeSchema).find((spec) => spec.id === name)
  return parsed.words(
    (name) => specOf(name)?.displayName ?? name,
    (name, value) => {
      if (typeof value === 'boolean') return t(value ? 'formula.words.value.true' : 'formula.words.value.false')
      if (value === null) return t('formula.words.value.none')
      const widget = specOf(name)?.widget
      const plain = typeof value === 'bigint' ? Number(value) : value
      return (widget === undefined ? undefined : normalizedComboOptions(widget).find((option) => option.value === plain)?.label) ?? String(value)
    },
  )
}

/**
 * What a row's condition may name: the subgraph node's own inputs, by id.
 * An id the formula language cannot name is left out, so it can never be
 * read by a condition (an imported workflow's slot ids are often UUIDs).
 */
export function boundaryConditionScope(schema: Pick<NodeSchema, 'body'>): FormulaScope {
  const own = scopeNamesOf(schema.body)
  const nameable = (name: string): boolean => name.split('.').every(isRowId)
  return {
    names: new Map([...own.names].filter(([name]) => nameable(name))),
    inputs: new Set([...own.inputs].filter(nameable)),
    assets: new Set([...own.assets].filter(nameable)),
    typeChoices: new Set([...own.typeChoices].filter(nameable)),
  }
}
