/**
 * Structured search filters: the `kind:` / `in:` / `out:` token grammar
 * shared by every node-shaped search surface (add-node palette, link-drop
 * search, and blueprint browsing later). Parsing lives in core so the
 * grammar behaves identically everywhere; the residual text ranks through
 * the shared scorer exactly as before.
 *
 * Port filters match by TYPE STRUCTURE, never by enumerating concrete
 * forms: a generic node declaring `variable T allowed {image, latent}` is
 * ONE entry that matches both `in:image` and `in:latent`, because the
 * variable's allowed set is consulted - the "many forms of one node"
 * problem is solved by the type grammar, not by search pollution. The
 * same walk covers the whole body (group members, the rows of every
 * option, type-choice variants), so inputs that only exist in some
 * elaborations still make the node findable.
 */

import { admittedInputType, atomNamesOf, coercionTargetsOf, typesCompatible } from './schema/type-relations.js'
import { elaborateInterface, materializeFramesOf, type MaterializeFrame } from './schema/elaborate.js'
import { defaultValuesOf, initialDynamicStateOf } from './schema/body.js'
import {
  allRowsOf,
  cardinalityOf,
  parseAssetTypeId,
  parseStreamTypeId,
  parseListTypeId,
  typeExprFromTypeId,
  type InputSpec,
  type NodeSchema,
  type OutputSpec,
  type TypeExpr,
} from './schema/model.js'
import type { Json } from './format/document.js'

// ---------------------------------------------------------------------------
// Query parsing
// ---------------------------------------------------------------------------

/** Parsed structured filters plus the residual free-text query. */
export interface SearchFilters {
  /** The query with filter tokens removed; ranks through the shared scorer. */
  readonly text: string
  /** `kind:` tokens, lowercased and deduped. Undefined = no kind filter. */
  readonly kinds?: ReadonlySet<string>
  /** `in:` type tokens; EVERY one must be accepted by some input. */
  readonly inputs?: readonly string[]
  /** `out:` type tokens; EVERY one must be producible by some output. */
  readonly outputs?: readonly string[]
}

const FILTER_TOKEN = /^(kind|in|out):(.*)$/i

/**
 * Split a query into structured filter tokens and residual text. A filter
 * prefix with an EMPTY value (`in:` mid-typing) is ignored entirely - the
 * result set stays full while the user is still typing the type name.
 * Unknown prefixes stay in the text and rank as ordinary tokens.
 */
export function parseSearchFilters(query: string): SearchFilters {
  const kinds = new Set<string>()
  const inputs: string[] = []
  const outputs: string[] = []
  const text: string[] = []
  for (const token of query.trim().split(/\s+/).filter((t) => t.length > 0)) {
    const m = FILTER_TOKEN.exec(token)
    if (!m) {
      text.push(token)
      continue
    }
    const value = m[2]!.toLowerCase()
    if (value.length === 0) continue // incomplete filter: no-op, not a text token
    const prefix = m[1]!.toLowerCase()
    if (prefix === 'kind') kinds.add(value)
    else if (prefix === 'in') inputs.push(value)
    else outputs.push(value)
  }
  return {
    text: text.join(' '),
    ...(kinds.size > 0 ? { kinds } : {}),
    ...(inputs.length > 0 ? { inputs } : {}),
    ...(outputs.length > 0 ? { outputs } : {}),
  }
}

// ---------------------------------------------------------------------------
// Type-token matching
// ---------------------------------------------------------------------------

/**
 * A concrete atom name matches a token by full id or by its last
 * dot-segment, case-insensitively: 'image' hits both 'IMAGE' and
 * 'mypack.image'; a fully-qualified 'mypack.image' hits only that atom.
 */
const nameMatchesToken = (name: string, token: string): boolean => {
  const n = name.toLowerCase()
  const t = token.toLowerCase()
  if (n === t) return true
  const lastSegment = n.slice(n.lastIndexOf('.') + 1)
  return lastSegment === t
}

/**
 * Whether a declared port type can be the token's type in SOME form.
 * Structural, mirroring the solver's stance: variables consult their
 * allowed set (unconstrained = anything), unions any member, wildcards
 * everything. A structured token remains exact about its wrappers, while a
 * base token also discovers that base recursively inside list/asset wrappers.
 * This is a discovery rule only; it does not weaken connection compatibility.
 */
export function typeMatchesToken(t: TypeExpr, token: string): boolean {
  return matchesTypeToken(t, token, true)
}

function matchesTypeToken(t: TypeExpr, token: string, discoverWrapped: boolean): boolean {
  const listInner = parseListTypeId(token)
  const assetInner = parseAssetTypeId(token)
  const streamInner = parseStreamTypeId(token)
  switch (t.kind) {
    case 'wildcard':
      return true
    case 'variable':
      return t.allowedTypes === undefined || t.allowedTypes.some((a) => matchesTypeToken(a, token, discoverWrapped))
    case 'tuple':
      return t.elements.some((element) => matchesTypeToken(element, token, discoverWrapped))
    case 'tuple_element':
    case 'record_field':
      return false
    case 'record':
      return nameMatchesToken(t.name, token)
    case 'concrete':
      return listInner === undefined && assetInner === undefined && streamInner === undefined && nameMatchesToken(t.name, token)
    case 'union':
      return listInner === undefined && assetInner === undefined && streamInner === undefined && t.names.some((n) => nameMatchesToken(n, token))
    case 'list':
      return listInner !== undefined
        ? matchesTypeToken(t.element, listInner, false)
        : discoverWrapped && assetInner === undefined && streamInner === undefined && matchesTypeToken(t.element, token, true)
    case 'asset':
      return assetInner !== undefined
        ? matchesTypeToken(t.element, assetInner, false)
        : discoverWrapped && listInner === undefined && streamInner === undefined && matchesTypeToken(t.element, token, true)
    case 'stream':
      return streamInner !== undefined
        ? matchesTypeToken(t.element, streamInner, false)
        : discoverWrapped && listInner === undefined && assetInner === undefined && matchesTypeToken(t.element, token, true)
  }
}

/** Decode once, without rediscovering wrappers that the decoded value cannot feed. */
function inputTypeMatchesToken(t: TypeExpr, token: string, discoverWrapped = true): boolean {
  return matchesTypeToken(t, token, discoverWrapped) || coercionTargetsOf(token).some((decoded) => matchesTypeToken(t, decoded, false))
}

// ---------------------------------------------------------------------------
// Schema port matching
// ---------------------------------------------------------------------------

const portTypes = new WeakMap<NodeSchema, { input?: readonly TypeExpr[]; output?: readonly TypeExpr[] }>()

/** Every input or output type of the body at any depth, type-choice pins and their variants included. */
function* bodyTypes(schema: NodeSchema, side: 'input' | 'output'): Generator<TypeExpr> {
  let cached = portTypes.get(schema)
  if (cached === undefined) { cached = {}; portTypes.set(schema, cached) }
  const found = cached[side]
  if (found !== undefined) { yield* found; return }
  const types: TypeExpr[] = []
  for (const row of allRowsOf(schema.body)) {
    if (row.kind === side && !(row.kind === 'input' && row.hidden === true)) {
      types.push((row as InputSpec | OutputSpec).type)
      if (row.kind === 'input' && row.acceptsList) types.push(admittedInputType(row.type, row.acceptsList, 'list'))
    }
    if (side === 'input' && row.kind === 'typeChoice') {
      if (row.type !== undefined) types.push(row.type)
      for (const variant of row.variants ?? []) types.push(variant.type)
    }
  }
  cached[side] = types
  yield* types
}

/** Every admitted input type, including whole lists and rows in some members or options. */
export function* schemaInputTypes(schema: NodeSchema): Generator<TypeExpr> {
  yield* bodyTypes(schema, 'input')
}

/** Every declared output type, including rows that exist only in some members or options. */
export function* schemaOutputTypes(schema: NodeSchema): Generator<TypeExpr> {
  yield* bodyTypes(schema, 'output')
}

/**
 * Whether declared type-id HINTS satisfy the port filters - the blueprint
 * path, where descriptors carry author-declared boundaryInputs/
 * boundaryOutputs strings instead of a schema. Hints are untrusted
 * declarations passed through verbatim by the backend. They use the same
 * structural discovery, tolerant names and one-step input file decoding as
 * schemas. No hints declared = unknown interface = excluded
 * when a port filter is active (declaring hints is how a blueprint opts
 * into port search).
 */
export function hintsMatchPortFilters(
  hints: { readonly inputs?: readonly string[]; readonly outputs?: readonly string[] },
  filters: Pick<SearchFilters, 'inputs' | 'outputs'>,
): boolean {
  for (const token of filters.inputs ?? []) {
    if (!(hints.inputs ?? []).some((h) => inputTypeMatchesToken(typeExprFromTypeId(h), token))) return false
  }
  for (const token of filters.outputs ?? []) {
    if (!(hints.outputs ?? []).some((h) => typeMatchesToken(typeExprFromTypeId(h), token))) return false
  }
  return true
}

// ---------------------------------------------------------------------------
// Link-drop compatibility
// ---------------------------------------------------------------------------

/** Whether a link-drop anchor can narrow the search by type rather than side. */
export const hasKnownLinkDropAnchorType = (type: TypeExpr): boolean => {
  switch (type.kind) {
    case 'record':
      return true
    case 'record_field':
      return false
    case 'tuple':
      return type.elements.every(hasKnownLinkDropAnchorType)
    case 'tuple_element':
      return false
    case 'concrete':
      return type.name.length > 0
    case 'union':
      return type.names.length > 0 && type.names.every((name) => name.length > 0)
    case 'wildcard':
      return false
    case 'variable':
      return type.allowedTypes !== undefined &&
        type.allowedTypes.length > 0 &&
        type.allowedTypes.every(hasKnownLinkDropAnchorType)
    case 'list':
    case 'asset':
    case 'stream':
      return hasKnownLinkDropAnchorType(type.element)
  }
}

/**
 * Whether a schema can terminate a dangling noodle. The anchor is the
 * FIXED end's type; `seeking` is what the dragged end looks for, exactly
 * as the canvas drag gesture names it: seeking 'in' means the anchor is a
 * source and the schema must ACCEPT the anchor type at some input;
 * seeking 'out' means the anchor is an input and some output must FEED
 * it. Unknown anchors retain structural compatibility, including list
 * cardinality. Matching resolves the same fresh surface used by target selection,
 * including initial autogrow members and active dynamic forms. Explicitly
 * generic candidate ports remain valid fallbacks, after any compatible
 * closed-domain port. The COMBO participates as an ordinary concrete
 * atom, so this function needs no widget-specific vocabulary or provenance
 * rules.
 */
export function schemaMatchesLinkDrop(
  schema: NodeSchema,
  anchorType: TypeExpr,
  seeking: 'in' | 'out',
): boolean {
  return autoConnectTarget(schema, anchorType, seeking) !== undefined
}

/**
 * The auto-connect target after a link-drop insertion, resolved against the
 * FRESH node's elaborated interface (default values, no dynamic state, no
 * connections) - the same surface the canvas will render the moment the
 * node lands. For known anchors, closed-domain targets win over intentionally
 * generic targets. Unknown anchors use interface order among compatible pins.
 * Dynamic surfaces are first-class: a group's offered member is a legal target, carrying the `dynamic.materialize` frames the
 * connect must batch with (hazard N3), and a choice's start option
 * inputs are real addressable ports. A choice's own dropdown (switching
 * goes through dynamic.selectOption, never link.connect) is never a target. Undefined = no compatible target.
 */
export interface AutoConnectTarget {
  /** link.connect endpoint port: the row's flattened id. */
  readonly port: string
  /** The displayed pin name from the same elaborated row. */
  readonly label: string
  /** dynamic.materialize frames the connect must batch with, when the target is synthetic. */
  readonly materialize?: readonly MaterializeFrame[]
}

export function autoConnectTarget(
  schema: NodeSchema,
  anchorType: TypeExpr,
  seeking: 'in' | 'out',
): AutoConnectTarget | undefined {
  const knownAnchor = hasKnownLinkDropAnchorType(anchorType)
  // Declared types can rule a node out without elaborating every widget and
  // dynamic form. Unresolved projections must still reach the fresh interface.
  if (knownAnchor && ![...bodyTypes(schema, seeking === 'in' ? 'input' : 'output')].some((type) =>
    !hasKnownLinkDropAnchorType(type) || (seeking === 'in'
      ? typesCompatible(anchorType, type) : typesCompatible(type, anchorType)))) return undefined
  const values = defaultValuesOf(schema) as Record<string, Json>
  const { items, diagnostics } = elaborateInterface(schema, {
    values,
    dynamic: initialDynamicStateOf(schema),
  })
  if (diagnostics.some((diagnostic) => diagnostic.severity === 'error')) return undefined
  let genericFallback: AutoConnectTarget | undefined
  for (const item of items) {
    if (item.kind !== 'input' && item.kind !== 'output') continue
    if ((item.kind === 'input') !== (seeking === 'in')) continue
    if (item.kind === 'input' && item.spec.hidden === true) continue
    if (item.origin.kind === 'selector') continue
    if (item.kind === 'output' && item.wireable === false) continue
    const ok =
      item.kind === 'input'
        ? typesCompatible(anchorType, admittedInputType(item.spec.type, item.spec.acceptsList, cardinalityOf(anchorType)))
        : typesCompatible(item.spec.type, anchorType)
    if (!ok) continue
    const frames = materializeFramesOf(items, item)
    const target: AutoConnectTarget = {
      port: item.address.port,
      label: item.spec.displayName ?? item.spec.id,
      ...(frames !== undefined ? { materialize: frames } : {}),
    }
    if (!knownAnchor || hasKnownLinkDropAnchorType(item.spec.type)) return target
    genericFallback ??= target
  }
  return genericFallback
}

/** Case-insensitive full-id or last-dot-segment name equivalence. */
const lastSegment = (n: string): string => {
  const l = n.toLowerCase()
  return l.slice(l.lastIndexOf('.') + 1)
}

/**
 * Whether blueprint boundary HINTS can terminate a dangling noodle - the
 * descriptor path, where only author-declared type-id strings exist.
 * Matching preserves wrappers and the engine's one-step file coercion,
 * with the same tolerant atom-name rule as port filters. No
 * hints on the seeking side = unknown interface = excluded, mirroring
 * hintsMatchPortFilters (declaring hints is how a blueprint opts into
 * port-constrained search).
 */
export function hintsMatchLinkDrop(
  hints: { readonly inputs?: readonly string[]; readonly outputs?: readonly string[] },
  anchorType: TypeExpr,
  seeking: 'in' | 'out',
): boolean {
  const declared = seeking === 'in' ? hints.inputs : hints.outputs
  if (declared === undefined || declared.length === 0) return false
  if (!hasKnownLinkDropAnchorType(anchorType)) return declared.some((hint) => seeking === 'in'
    ? typesCompatible(anchorType, typeExprFromTypeId(hint))
    : typesCompatible(typeExprFromTypeId(hint), anchorType))
  const atoms = atomNamesOf(anchorType)
  if (atoms === undefined) return false
  return declared.some((h) =>
    atoms.some((a) => h.toLowerCase() === a.toLowerCase() || lastSegment(h) === lastSegment(a)) ||
    (seeking === 'in'
      ? atoms.some((a) => inputTypeMatchesToken(typeExprFromTypeId(h), a, false))
      : inputTypeMatchesToken(anchorType, h, false)),
  )
}

/**
 * Whether a schema satisfies the port filters: every `in:` token accepted
 * by some input in SOME form, every `out:` token producible by some
 * output. Kind filtering is the caller's concern (schemas don't know what
 * kind of palette entry carries them).
 */
export function schemaMatchesPortFilters(
  schema: NodeSchema,
  filters: Pick<SearchFilters, 'inputs' | 'outputs'>,
): boolean {
  for (const token of filters.inputs ?? []) {
    let hit = false
    for (const t of schemaInputTypes(schema)) {
      if (inputTypeMatchesToken(t, token)) {
        hit = true
        break
      }
    }
    if (!hit) return false
  }
  for (const token of filters.outputs ?? []) {
    let hit = false
    for (const t of schemaOutputTypes(schema)) {
      if (typeMatchesToken(t, token)) {
        hit = true
        break
      }
    }
    if (!hit) return false
  }
  return true
}
