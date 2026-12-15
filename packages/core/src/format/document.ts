/**
 * Workflow document format v1. THE authoritative serialized format.
 *
 * Design rules (from the architecture plan, section 16):
 * - One format. The API prompt is compiler *output*, never authored.
 * - Values are keyed by schema input id - never positional arrays.
 * - Semantic state (what executes) and view state (how it looks) are separate
 *   subtrees, so the execution-semantic hash covers exactly `graphs` + the
 *   semantic parts of nodes, and layout edits never dirty it.
 * - Subgraphs are definitions + instances by reference. Copies stay synced by
 *   sharing the definition; detach clones it.
 * - Named nets are first-class hyperedges scoped to one graph definition.
 * - Extensions get a namespaced escape hatch (`ext`) at every level; unknown
 *   data round-trips untouched.
 * - `formatVersion` + migration pipeline: old documents are migrated forward
 *   on load, one version step at a time.
 */

import type {
  ControlSurfaceId,
  GraphDefId,
  LineageId,
  LinkEndpoint,
  LinkId,
  NetId,
  NodeId,
  OccurrenceRef,
  PortId,
  PortRef,
  RerouteId,
} from '../ids.js'
import type { TypeExpr } from '../schema/model.js'

/** JSON-serializable value. The document contains nothing else. */
export type Json = null | boolean | number | string | readonly Json[] | JsonObject
export interface JsonObject {
  readonly [key: string]: Json
}

export type AssetRef = JsonObject & {
  readonly digest: string
  readonly name: string
  readonly size: number
  readonly mediaType: string
  readonly virtualPath: string
}

/** Namespaced extension data: key = extension id (e.g. 'vhs'). */
export type ExtData = Readonly<Record<string, Json>>

/**
 * Current document format version.
 *
 * Pre-release policy: v1 is UNSTABLE until the first public release; breaking
 * shape changes revise v1 in place (fixtures/tests updated) rather than
 * minting versions that only ever existed inside this repo. The migration
 * chain (migrate.ts) starts at the first released version; until then the
 * pipeline is kept honest by synthetic-step tests over the full load path.
 */
export const FORMAT_VERSION = 1

// ---------------------------------------------------------------------------
// Nodes
// ---------------------------------------------------------------------------

/** Execution-affecting node mode. Plain document state, changed via commands. */
export type NodeMode = 'active' | 'muted' | 'bypassed'

/**
 * Live sampling preview spend (backend PR #407): off disables previews,
 * cheap uses the latent projection, quality uses a decoder model when one
 * is available, auto lets the server pick. Stored on documents and nodes
 * as an OVERRIDE (absent = inherit); the app's global setting is the
 * outermost default. Never part of execution semantics: preview modes
 * change what the run streams, not what it computes.
 */
export type PreviewMode = 'off' | 'cheap' | 'quality' | 'auto'
export const PREVIEW_MODES: readonly PreviewMode[] = ['off', 'cheap', 'quality', 'auto']

/**
 * Value-controller state (control_after_generate and kin). First-class
 * structured state keyed by input id - NEVER a phantom positional widget.
 */
export type ControllerMode = 'fixed' | 'increment' | 'decrement' | 'randomize'

/**
 * Dynamic-interface state a node needs to persist so its elaborated interface
 * is reproducible: which members exist in each autogrow family (ids stable
 * across regrowth), which schema-authored dynamic choice is selected, etc.
 * Keyed by the schema port id of the dynamic construct.
 */
export interface DynamicPortState {
  /** Ordered member ids for an autogrow family. */
  readonly members?: readonly string[]
  /** Presentation-only labels keyed by stable member id. */
  readonly memberLabels?: Readonly<Record<string, string>>
  /**
   * Next fresh member ordinal for this family (command-maintained). Keeps
   * member ids from ever being recycled after removal - elaboration mints
   * fresh ids from max(seq, highest used suffix + 1).
   */
  readonly seq?: number
  /** Selected schema-authored choice (DynamicCombo option or DynamicSlot variant). */
  readonly selected?: string
  /** Occurrence-authored editable COMBO choices; order and duplicate entries are significant. */
  readonly options?: readonly (string | number | boolean)[]
}

export type DynamicAddressResolution =
  | { readonly kind: 'opaque' }
  | { readonly kind: 'missing' }
  | {
      readonly kind: 'resolved'
      /** Every group the address lies within, with the member it lies in. */
      readonly references: readonly { readonly construct: string; readonly member: string }[]
    }

const isFamilyState = (state: DynamicPortState): boolean =>
  state.members !== undefined || state.seq !== undefined

/**
 * Resolve a flattened id against persisted group state. A group's member
 * key is the id segment after the group's own id (`items.item1.amount` lies
 * in member `item1` of `items`), and nested groups are top-level keys whose
 * ids contain their ancestor member keys, so every group the id lies within
 * is checked, not merely the innermost. Commands remain schema-blind: an id
 * is opaque until a group state claims it, after which every member must be
 * stored.
 */
export function resolveDynamicAddress(
  ref: { readonly port: string },
  dynamic: Readonly<Record<string, DynamicPortState>> | undefined,
): DynamicAddressResolution {
  const references: { construct: string; member: string }[] = []
  for (const [construct, state] of Object.entries(dynamic ?? {})
    .filter(([construct, state]) => isFamilyState(state) && ref.port.startsWith(`${construct}.`))
    .sort(([a], [b]) => a.length - b.length)) {
    const member = ref.port.slice(construct.length + 1).split('.')[0] ?? ''
    if (member.length === 0) continue
    if (!state.members?.includes(member)) return { kind: 'missing' }
    references.push({ construct, member })
  }

  return references.length === 0 ? { kind: 'opaque' } : { kind: 'resolved', references }
}

/** Occurrence-local repetition contract for a subgraph instance. */
export interface RegionContract {
  readonly kind: 'map' | 'fold' | 'while' | 'repeat'
  /** Occurrence-owned whole-number input used instead of element lists. */
  readonly countPort?: string
  /** Boundary output checked after the round; true stops repetition. */
  readonly untilOutput?: string
  /** Boundary input ids receiving one list element per iteration. */
  readonly elementPorts?: readonly string[]
  /** Boundary input ids carrying loop state. */
  readonly statePorts?: readonly string[]
  /**
   * Boundary output roles. Omission is the canonical gather representation;
   * explicit gather entries are accepted for format compatibility.
   */
  readonly outputRoles?: Readonly<Record<string,
    | { readonly kind: 'gather' }
    | { readonly kind: 'compact' }
    | { readonly kind: 'flatten' }
    | { readonly kind: 'last' }
    | { readonly kind: 'state'; readonly statePort: string }
  >>
  /** Boundary output consumed as the while continuation condition. */
  readonly continueOutput?: string
  readonly binding?: 'zip' | 'cross' | 'broadcast'
  readonly maxIterations?: number
  readonly cachePolicy?: 'reuse' | 'rerun'
  /** Execution target ('auto' | 'local' | '@machine' | '@pool'). */
  readonly executionTarget?: string
}

/** True when value is a syntactically valid execution target ('auto', 'local', '@machine', 'worker'). */
export function isValidExecutionTarget(value: unknown): value is string {
  if (typeof value !== 'string' || value.length === 0 || /\s/.test(value)) return false
  const stripped = value.startsWith('@') ? value.slice(1) : value
  return stripped.length > 0
}

/** Normalize an execution target to a placement worker name, or undefined for 'auto' / unset. */
export function normalizeExecutionTarget(target: string | undefined): string | undefined {
  if (target === undefined) return undefined
  const trimmed = target.trim()
  if (trimmed === '' || trimmed === 'auto') return undefined
  if (trimmed === 'local') return 'local'
  return trimmed.startsWith('@') ? trimmed.slice(1) : trimmed
}

export interface RegionShapeProblem {
  readonly field: string
  readonly message: string
}

/** Strict shape check shared by load, command, and collaboration ingress. */
export function regionContractShapeProblems(value: unknown): readonly RegionShapeProblem[] {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return [{ field: '', message: 'expected an object' }]
  }
  const region = value as Record<string, unknown>
  const problems: RegionShapeProblem[] = []
  const known = new Set(['kind', 'countPort', 'untilOutput', 'elementPorts', 'statePorts', 'outputRoles', 'continueOutput', 'binding', 'maxIterations', 'cachePolicy', 'executionTarget'])
  for (const key of Object.keys(region)) {
    if (!known.has(key)) problems.push({ field: `.${key}`, message: 'unknown region property' })
  }
  if (region.kind !== 'map' && region.kind !== 'fold' && region.kind !== 'while' && region.kind !== 'repeat') {
    problems.push({ field: '.kind', message: "expected one of 'map'|'fold'|'while'|'repeat'" })
  }
  for (const field of ['countPort', 'untilOutput'] as const) {
    if (region[field] !== undefined && (typeof region[field] !== 'string' || region[field].length === 0)) {
      problems.push({ field: `.${field}`, message: 'expected a non-empty string' })
    }
  }
  for (const field of ['elementPorts', 'statePorts'] as const) {
    const ports = region[field]
    if (ports === undefined) continue
    if (!Array.isArray(ports)) {
      problems.push({ field: `.${field}`, message: 'expected an array' })
      continue
    }
    const seen = new Set<string>()
    ports.forEach((id, index) => {
      if (typeof id !== 'string' || id.length === 0) {
        problems.push({ field: `.${field}[${index}]`, message: 'expected a non-empty string' })
      } else if (seen.has(id)) {
        problems.push({ field: `.${field}[${index}]`, message: `duplicate port id '${id}'` })
      } else {
        seen.add(id)
      }
    })
  }
  if (region.outputRoles !== undefined) {
    if (typeof region.outputRoles !== 'object' || region.outputRoles === null || Array.isArray(region.outputRoles)) {
      problems.push({ field: '.outputRoles', message: 'expected an object' })
    } else {
      for (const [id, role] of Object.entries(region.outputRoles)) {
        if (id.length === 0) problems.push({ field: '.outputRoles', message: 'output ids must be non-empty' })
        if (typeof role !== 'object' || role === null || Array.isArray(role)) {
          problems.push({ field: `.outputRoles.${id}`, message: 'expected an output role object' })
          continue
        }
        const fields = Object.keys(role)
        const kind = (role as Record<string, unknown>).kind
        if (kind === 'gather' || kind === 'compact' || kind === 'flatten' || kind === 'last') {
          if (fields.some((field) => field !== 'kind')) {
            problems.push({ field: `.outputRoles.${id}`, message: `${kind} role accepts only 'kind'` })
          }
        } else if (kind === 'state') {
          if (fields.some((field) => field !== 'kind' && field !== 'statePort')) {
            problems.push({ field: `.outputRoles.${id}`, message: "state role accepts only 'kind' and 'statePort'" })
          }
          const statePort = (role as Record<string, unknown>).statePort
          if (typeof statePort !== 'string' || statePort.length === 0) {
            problems.push({ field: `.outputRoles.${id}.statePort`, message: 'expected a non-empty string' })
          }
        } else {
          problems.push({ field: `.outputRoles.${id}.kind`, message: "expected 'gather', 'compact', 'state', 'flatten', or 'last'" })
        }
      }
    }
  }
  if (region.continueOutput !== undefined && (typeof region.continueOutput !== 'string' || region.continueOutput.length === 0)) {
    problems.push({ field: '.continueOutput', message: 'expected a non-empty string' })
  }
  if (region.binding !== undefined && region.binding !== 'zip' && region.binding !== 'cross' && region.binding !== 'broadcast') {
    problems.push({ field: '.binding', message: "expected 'zip', 'cross', or 'broadcast'" })
  }
  if (region.maxIterations !== undefined &&
      (typeof region.maxIterations !== 'number' || !Number.isSafeInteger(region.maxIterations) || region.maxIterations < 0)) {
    problems.push({ field: '.maxIterations', message: 'expected a safe integer >= 0' })
  }
  if (region.cachePolicy !== undefined && region.cachePolicy !== 'reuse' && region.cachePolicy !== 'rerun') {
    problems.push({ field: '.cachePolicy', message: "expected 'reuse' or 'rerun'" })
  }
  if (region.executionTarget !== undefined && !isValidExecutionTarget(region.executionTarget)) {
    problems.push({ field: '.executionTarget', message: 'expected a non-empty execution target without whitespace' })
  }
  return problems
}

export interface NodeData {
  readonly id: NodeId
  /**
   * Node type: a backend node id ('KSampler'), or a subgraph instance
   * ('#<GraphDefId>'). Subgraph instances behave exactly like nodes; their
   * schema is derived from the definition boundary.
   */
  readonly type: string
  /** Frontend-owned document node excluded from execution. */
  readonly virtual?: true
  /** Input values keyed by schema input id. Only present for widget-backed inputs. */
  readonly values: Readonly<Record<string, Json>>
  /** Controller modes keyed by input id (only inputs whose spec has a controller slot). */
  readonly controllers?: Readonly<Record<string, ControllerMode>>
  /** Closed typed-number chains by first member; anchors survive rounding and workflow reload. */
  readonly numberChains?: Readonly<Record<string, { readonly ratio?: readonly [number, number] }>>
  readonly mode?: NodeMode // default 'active'
  readonly dynamic?: Readonly<Record<string, DynamicPortState>>
  /** Extra input membership only; the node schema supplies every input's type. */
  readonly additionalInputs?: readonly string[]
  /** Present only on subgraph occurrences that execute as repetition regions. */
  readonly region?: RegionContract
  /** Execution target override ('auto' | 'local' | '@machine' | '@pool'). */
  readonly executionTarget?: string
  /** Node title override (semantic: appears in exports/diagnostics). */
  readonly title?: string
  /**
   * Live-preview override for this node (absent = inherit the workflow
   * override or global setting). On a subgraph instance it covers every
   * node the instance lowers to. Excluded from the semantic hash.
   */
  readonly previews?: PreviewMode
  readonly ext?: ExtData
}

// ---------------------------------------------------------------------------
// Links and named nets
// ---------------------------------------------------------------------------

export interface LinkData {
  readonly id: LinkId
  readonly from: LinkEndpoint // an output port or a reroute
  readonly to: LinkEndpoint // an input port or a reroute
  /**
   * Extension data is SEMANTIC only on consumer-delivering links (`to` is a
   * node input). On structural feeds into a reroute it is view-only: the
   * semantic hash ignores it and dissolving the reroute preserves only the
   * consumer segment's ext.
   */
  readonly ext?: ExtData
}

/**
 * Reroute: a structural junction vertex that links pass through. Pure
 * topology-with-geometry: topology here (so links can reference it),
 * position in view state, NO type/values/mode (its effective type is derived
 * by tracing to the real producing output; the compiler lowers reroutes away
 * entirely). At most one link may target a reroute (its driver); any number
 * may leave it (fan-out). Owned by one graph definition or concrete
 * occurrence, like the links that reference it.
 */
export interface RerouteData {
  readonly id: RerouteId
  readonly ext?: ExtData
}

/**
 * Named net: one source output feeding N sink inputs, addressed by name
 * instead of drawn point-to-point. Compiles to direct links. Scoped to its
 * graph definition; never crosses subgraph boundaries.
 */
export interface NamedNetData {
  readonly id: NetId
  readonly name: string
  readonly source: PortRef // an output
  readonly sinks: readonly PortRef[] // inputs
  readonly ext?: ExtData
}

// ---------------------------------------------------------------------------
// Graph definitions and subgraphs
// ---------------------------------------------------------------------------

/**
 * How a boundary item attaches to an inner node's interface. The `kind`
 * discriminant is REQUIRED and explicit - a binding's meaning must never
 * flip because an inner schema changed shape (hazard N2: one canonical
 * spelling per state):
 *
 * - 'port': a concrete endpoint. `port` is the inner row's flattened id -
 *   exactly PortRef semantics.
 * - 'construct': a whole group, choice, type choice or described row, named
 *   by its flattened id. The instance carries the whole construct: a group's
 *   member template and growth rule (each instance owns the members it adds
 *   after the definition's own), every option of a choice (each instance
 *   picks), a type choice's variants, a described row's description.
 * - 'widgetTap': an output endpoint backed by one static inner widget input.
 *   `tap` is the input id. This remains distinct from a node output port so
 *   compilation can preserve linked-input and stored-value tap semantics.
 */
export interface PortBoundaryBinding {
  readonly kind: 'port'
  readonly node: NodeId
  readonly port: PortId
  readonly tap?: never
  /** Retained junction attachment; node/port names its schema authority. */
  readonly viaReroute?: RerouteId
}

export interface ConstructBoundaryBinding {
  readonly kind: 'construct'
  readonly node: NodeId
  readonly port: PortId
  readonly tap?: never
  readonly viaReroute?: never
}

export interface WidgetTapBoundaryBinding {
  readonly kind: 'widgetTap'
  readonly node: NodeId
  readonly tap: PortId
  readonly port?: never
  readonly viaReroute?: RerouteId
}

/** An interface slot whose type is declared independently of a node endpoint. */
export interface UnboundBoundaryBinding {
  readonly kind: 'unbound'
  readonly type: TypeExpr
  /** An output passing through the named input of this same boundary. */
  readonly fromInput?: string
  readonly node?: never
  readonly port?: never
  readonly tap?: never
  readonly viaReroute?: RerouteId
}

export type BoundaryBinding = PortBoundaryBinding | ConstructBoundaryBinding | WidgetTapBoundaryBinding | UnboundBoundaryBinding

export type NodeBoundaryBinding = PortBoundaryBinding | ConstructBoundaryBinding | WidgetTapBoundaryBinding

/** A binding that names an inner row by its flattened id: a port or a whole construct. */
export type RouteBoundaryBinding = PortBoundaryBinding | ConstructBoundaryBinding

/** Whether a boundary endpoint is addressed by node identity. */
export const isNodeBoundaryBinding = (binding: BoundaryBinding): binding is NodeBoundaryBinding =>
  binding.kind === 'port' || binding.kind === 'construct' || binding.kind === 'widgetTap'

/** Whether a binding names an inner row by its flattened id. */
export const isRouteBoundaryBinding = (binding: BoundaryBinding): binding is RouteBoundaryBinding =>
  binding.kind === 'port' || binding.kind === 'construct'

/**
 * A subgraph definition's boundary: the ordered interface it exposes.
 * Boundary inputs bind to ports. Boundary outputs may additionally bind to
 * widget taps. This derives the instance NodeSchema.
 */
export interface BoundaryItem {
  /** Port id the instance exposes (unique within the boundary). */
  readonly id: string
  readonly displayName?: string
  /** Inner endpoint this boundary item binds to. */
  readonly binds: BoundaryBinding
  /**
   * Fan-out: ADDITIONAL inner inputs this boundary input also drives.
   * Input-side only, and only when the primary `binds` is a 'port' or a
   * 'construct' binding; every entry has the primary's kind, and a forwarded
   * construct drives only constructs of the same shape. The PRIMARY binding stays
   * authoritative for the derived type/widget; additional targets receive
   * the same connection or promoted value at compile. Canonical form: omit
   * when empty (never `[]`), and no target may repeat the primary or
   * another entry.
   */
  readonly alsoBinds?: readonly BoundaryBinding[]
  /**
   * For boundary inputs bound to widget-backed inner inputs: whether the
   * widget is promoted onto the instance (shown as the instance's own
   * widget). Only meaningful for 'port' bindings.
   */
  readonly promoted?: boolean
  /**
   * Presentation only: the input still drives its bound fields exactly as a
   * wired one does, but no wire is drawn from the Inputs panel and the panel
   * row has no pin. Valid on a promoted field or a whole construct. Never semantic:
   * compile and the cache key ignore it.
   */
  readonly wireHidden?: true
  /**
   * Layout only, like `displayName`; none of the three reaches compile, a
   * value or a cache key. `tooltip` is the row's help text on every
   * instance. `limits` narrows a promoted number field's range on every
   * instance and may never widen the inner field's range. `visible` says
   * when an input row shows on an instance: a formula over the instance's
   * own inputs; absent means always.
   */
  readonly tooltip?: string
  readonly limits?: BoundaryLimits
  readonly visible?: { readonly formula: string }
  readonly ext?: ExtData
}

/** A narrowed range for a promoted number field; at least one bound. */
export interface BoundaryLimits {
  readonly min?: number
  readonly max?: number
}

/** An input of the subgraph node, at its place in the boundary body. */
export interface BoundaryInputEntry extends BoundaryItem {
  readonly kind: 'input'
}

/** An output of the subgraph node, at its place in the boundary body. */
export interface BoundaryOutputEntry extends BoundaryItem {
  readonly kind: 'output'
}

/** A declared button forwarded from one inner node, with no value or wire. */
export interface BoundaryButtonEntry {
  readonly kind: 'button'
  readonly id: string
  readonly node: NodeId
  readonly button: string
}

/** A box that opens and closes. Layout only: it opens no scope. */
export interface BoundarySectionEntry {
  readonly kind: 'section'
  /** Unique among the boundary's sections. */
  readonly id: string
  readonly displayName?: string
  readonly collapsedByDefault?: true
  /** False: the open box shows no name, only the tab that closes it. */
  readonly openName?: false
  readonly rows: readonly BoundaryEntry[]
}

/** Two to four inputs side by side on one line. Layout only. */
export interface BoundaryLineEntry {
  readonly kind: 'line'
  readonly rows: readonly BoundaryInputEntry[]
}

export type BoundaryEntry = BoundaryInputEntry | BoundaryOutputEntry | BoundaryButtonEntry | BoundarySectionEntry | BoundaryLineEntry

/**
 * A subgraph definition's boundary: one ordered body in the order the
 * subgraph node draws it. Inputs and outputs keep their ids wherever they
 * sit; sections and lines are layout and never change a value, a wire or a
 * cache key.
 */
export interface Boundary {
  readonly body: readonly BoundaryEntry[]
}

/** Path segments from a boundary to one of its items. */
export type BoundaryItemPath = readonly (string | number)[]

/** A boundary's items of one side in body order, with the path to each. */
export function boundaryItemsWithPaths(
  boundary: Boundary | undefined,
  side: 'inputs' | 'outputs',
): readonly { readonly item: BoundaryItem; readonly path: BoundaryItemPath }[] {
  const kind = side === 'inputs' ? 'input' : 'output'
  const found: { item: BoundaryItem; path: BoundaryItemPath }[] = []
  const visit = (entries: readonly BoundaryEntry[], path: BoundaryItemPath): void => {
    for (const [index, entry] of entries.entries()) {
      if (entry.kind === 'section' || entry.kind === 'line') visit(entry.rows, [...path, index, 'rows'])
      else if (entry.kind === kind) found.push({ item: entry, path: [...path, index] })
    }
  }
  if (boundary !== undefined) visit(boundary.body, ['body'])
  return found
}

/** A boundary's items of one side, in body order. */
export const boundaryItems = (boundary: Boundary | undefined, side: 'inputs' | 'outputs'): readonly BoundaryItem[] =>
  boundaryItemsWithPaths(boundary, side).map(({ item }) => item)

/** An item without any wire to the subgraph's contents, regardless of outside wires. */
export const isDisconnectedBoundaryItem = (graph: GraphDef, item: BoundaryItem): boolean =>
  ![item.binds, ...item.alsoBinds ?? []].some((binding) => binding.viaReroute !== undefined
    ? graph.reroutes[binding.viaReroute] !== undefined : binding.kind === 'unbound'
      ? binding.fromInput !== undefined && boundaryItems(graph.boundary, 'inputs').some((input) => input.id === binding.fromInput)
      : graph.nodes[binding.node] !== undefined)

/** Buttons in body order, including those inside layout sections. */
export const boundaryButtons = (boundary: Boundary | undefined): readonly BoundaryButtonEntry[] =>
  (boundary?.body ?? []).flatMap((entry) => entry.kind === 'button' ? [entry]
    : entry.kind === 'section' ? boundaryButtons({ body: entry.rows }) : [])

const entryOf = (item: BoundaryItem, side: 'inputs' | 'outputs'): BoundaryInputEntry | BoundaryOutputEntry =>
  side === 'inputs' ? { ...item, kind: 'input' } : { ...item, kind: 'output' }

/** A fresh boundary: the inputs, then the outputs. */
export const boundaryOf = (inputs: readonly BoundaryItem[], outputs: readonly BoundaryItem[]): Boundary => ({
  body: [...inputs.map((item) => entryOf(item, 'inputs')), ...outputs.map((item) => entryOf(item, 'outputs'))],
})

/**
 * Replaces each item of a boundary by `map(item, side, index)`, keeping every
 * item's place among sections and lines. `undefined` removes the item; a line
 * left with one input becomes that input's own row, and an empty line goes.
 */
export function mapBoundaryItems(
  boundary: Boundary,
  map: (item: BoundaryItem, side: 'inputs' | 'outputs', index: number) => BoundaryItem | undefined,
  mapButton: (entry: BoundaryButtonEntry) => BoundaryButtonEntry | undefined = (entry) => entry,
): Boundary {
  const next = { inputs: 0, outputs: 0 }
  const visit = (entries: readonly BoundaryEntry[]): BoundaryEntry[] => entries.flatMap((entry): BoundaryEntry[] => {
    if (entry.kind === 'button') {
      const mapped = mapButton(entry)
      return mapped === undefined ? [] : [mapped]
    }
    if (entry.kind === 'section') return [{ ...entry, rows: visit(entry.rows) }]
    if (entry.kind === 'line') {
      const rows = visit(entry.rows) as BoundaryInputEntry[]
      return rows.length > 1 ? [{ ...entry, rows }] : rows
    }
    const side = entry.kind === 'input' ? 'inputs' : 'outputs'
    const { kind: _kind, ...item } = entry
    const mapped = map(item, side, next[side]++)
    if (mapped === undefined) return []
    const { kind: _drop, ...plain } = mapped as BoundaryItem & { kind?: unknown }
    return [{ ...plain, kind: entry.kind } as BoundaryEntry]
  })
  return { body: visit(boundary.body) }
}

/**
 * Sets one side's items to `items`, matched by id: an item the boundary holds
 * is replaced at its place among sections and lines, an item it lacks is
 * added, and an item `items` lacks is removed. A new input goes at the end
 * of the top level before the outputs that end it; a new output goes at the
 * very end.
 */
export function withBoundaryItems(
  boundary: Boundary | undefined,
  side: 'inputs' | 'outputs',
  items: readonly BoundaryItem[],
): Boundary {
  const byId = new Map(items.map((item) => [item.id, item]))
  const kept = mapBoundaryItems(boundary ?? { body: [] }, (item, itemSide) =>
    itemSide !== side ? item : byId.get(item.id))
  const present = new Set(boundaryItems(kept, side).map((item) => item.id))
  const added = items.filter((item) => !present.has(item.id)).map((item) => entryOf(item, side))
  if (added.length === 0) return kept
  const body = [...kept.body]
  if (side === 'outputs') return { body: [...body, ...added] }
  let at = body.length
  while (at > 0 && body[at - 1]!.kind === 'output') at--
  body.splice(at, 0, ...added)
  return { body }
}

// ---------------------------------------------------------------------------
// Sparse occurrence-local topology overlays
// ---------------------------------------------------------------------------

/** One exact authored binding selected at a concrete boundary hop. */
export interface BoundaryRouteLeg {
  readonly graph: GraphDefId
  readonly boundaryId: string
  readonly binding: BoundaryBinding
}

/** Stable identity of a parent-owned delivery projected into an occurrence. */
export type ParentDeliveryIdentity =
  | { readonly kind: 'link'; readonly graph: GraphDefId; readonly linkId: LinkId }
  | {
      readonly kind: 'netSink'
      readonly graph: GraphDefId
      readonly netId: NetId
      readonly to: PortRef
    }

/** Negative overlay entries for shared or projected deliveries. */
export type SuppressedDelivery =
  | { readonly kind: 'link'; readonly linkId: LinkId }
  | { readonly kind: 'netSink'; readonly netId: NetId; readonly to: PortRef }
  | {
      readonly kind: 'projectedLeg'
      readonly delivery: ParentDeliveryIdentity
      readonly route: readonly BoundaryRouteLeg[]
    }

/** Source-coordinate endpoint of one occurrence-owned link. */
export type OccurrenceLinkEndpoint =
  | {
      readonly kind: 'body'
      readonly endpoint: LinkEndpoint
    }
  | {
      readonly kind: 'boundary'
      readonly occurrence: OccurrenceRef
      readonly address: {
        readonly port: PortId
      }
      /** Authored boundary fan-out hops, outermost first. */
      readonly route: readonly BoundaryRouteLeg[]
    }

/** One link whose identity is scoped to its occurrence topology owner. */
export interface OccurrenceLinkData {
  readonly id: LinkId
  readonly from: OccurrenceLinkEndpoint
  readonly to: OccurrenceLinkEndpoint
  readonly ext?: ExtData
}

/** Sparse topology owned by exactly one concrete subgraph occurrence. */
export interface OccurrenceTopology {
  readonly owner: OccurrenceRef
  readonly bodyGraph: GraphDefId
  readonly links: Readonly<Record<string, OccurrenceLinkData>>
  readonly reroutes?: Readonly<Record<string, RerouteData>>
  readonly suppressedDeliveries?: readonly SuppressedDelivery[]
  readonly nextOrdinal: number
  readonly actorCursors?: Readonly<Record<string, number>>
  readonly ext?: ExtData
}

/** Counts retained by one concrete node, independently of its shared definition. */
export interface OccurrenceListCounts {
  readonly owner: OccurrenceRef
  readonly graphId: GraphDefId
  readonly counts: Readonly<Record<string, number>>
}

const boundaryBindingIdentity = (binding: BoundaryBinding): readonly Json[] =>
  binding.kind === 'unbound'
    ? [binding.kind, binding.type as unknown as Json, ...(binding.viaReroute !== undefined ? [binding.viaReroute] : []), ...(binding.fromInput === undefined ? [] : [{ fromInput: binding.fromInput }])]
    : binding.kind === 'widgetTap'
    ? [binding.kind, binding.node, binding.tap, ...(binding.viaReroute !== undefined ? [binding.viaReroute] : [])]
    : [
        binding.kind,
        binding.node,
        binding.port,
        ...(binding.viaReroute !== undefined ? [binding.viaReroute] : []),
      ]

/**
 * Canonical structural binding identity. Every exposure-changing field
 * participates.
 */
export const boundaryBindingKey = (binding: BoundaryBinding): string =>
  JSON.stringify(boundaryBindingIdentity(binding))

/** Canonical structural route identity, preserving outermost-first hop order. */
export const boundaryRouteKey = (route: readonly BoundaryRouteLeg[]): string =>
  JSON.stringify(route.map((leg) => [leg.graph, leg.boundaryId, boundaryBindingIdentity(leg.binding)]))

const portRefIdentity = (ref: PortRef): readonly Json[] => [ref.node, ref.port]

/** Canonical key used to sort and deduplicate occurrence suppressions. */
export const suppressedDeliveryKey = (delivery: SuppressedDelivery): string => {
  if (delivery.kind === 'link') return JSON.stringify(['link', delivery.linkId])
  if (delivery.kind === 'netSink')
    return JSON.stringify(['netSink', delivery.netId, portRefIdentity(delivery.to)])
  const parent = delivery.delivery.kind === 'link'
    ? ['link', delivery.delivery.graph, delivery.delivery.linkId]
    : ['netSink', delivery.delivery.graph, delivery.delivery.netId, portRefIdentity(delivery.delivery.to)]
  return JSON.stringify(['projectedLeg', parent, JSON.parse(boundaryRouteKey(delivery.route)) as Json])
}

export interface GraphDef {
  readonly id: GraphDefId
  readonly name: string
  readonly nodes: Readonly<Record<string, NodeData>>
  readonly links: Readonly<Record<string, LinkData>>
  readonly nets: Readonly<Record<string, NamedNetData>>
  readonly reroutes: Readonly<Record<string, RerouteData>>
  /** Present only on subgraph definitions (absent on the root graph). */
  readonly boundary?: Boundary
  /** Keep wall pins after their last inside wire is disconnected, for all uses. */
  readonly keepUnusedPins?: boolean
  /** Default execution target for occurrences of this subgraph ('auto' | 'local' | '@machine' | '@pool'). */
  readonly executionTarget?: string
  /** Monotonic ID allocation cursor; IDs are never reused within a definition. */
  readonly nextOrdinal: number
  /**
   * Per-actor allocation cursors for shared sessions (ids mint as
   * `<prefix><ordinal>-<actorId>` from the actor's own cursor, so
   * concurrent actors can never collide; see commands/alloc.ts). Each
   * cursor is monotonic and never reused, like nextOrdinal. Optional
   * (absent = no shared-mode allocations yet) so existing documents stay
   * valid unchanged.
   */
  readonly actorCursors?: Readonly<Record<string, number>>
  readonly ext?: ExtData
}

// ---------------------------------------------------------------------------
// Control surfaces (mode panels, selectors) - serialized, not compiled
// ---------------------------------------------------------------------------

export interface ControlSurfaceData {
  readonly id: ControlSurfaceId
  /** Registered surface type (e.g. 'core.modePanel', 'core.selector'). */
  readonly type: string
  /** Declarative bindings: stable node/group ids or structural queries. */
  readonly config: JsonObject
  readonly ext?: ExtData
}

// ---------------------------------------------------------------------------
// View state (never part of the semantic hash)
// ---------------------------------------------------------------------------

export interface Vec2 {
  readonly x: number
  readonly y: number
}

export interface NodeViewState {
  /** Absent keeps the scene builder's deterministic fallback position. */
  readonly position?: Vec2
  /** Manual size override; absent = auto-sized from the row stack. */
  readonly size?: { readonly width: number; readonly height: number }
  /** The placed subgraph opens on its parent canvas; its closed node size stays separate. */
  readonly frame?: {
    readonly open: boolean
    readonly width?: number
    readonly height?: number
    readonly origin?: { readonly x: number; readonly y: number }
    /** Header placement retained when adding a wall pin grows only that wall. */
    readonly header?: { readonly x: number; readonly width: number; readonly stripWidth: number }
    /** Positions displaced by opening; a person's subsequent move removes its entry. */
    readonly neighbours?: Readonly<Record<string, {
      readonly before?: { readonly x: number; readonly y: number }
      readonly after: { readonly x: number; readonly y: number }
    }>>
    readonly boundaryNeighbours?: Readonly<Partial<Record<'inputs' | 'outputs', {
      readonly before?: { readonly x: number; readonly y: number }
      readonly after: { readonly x: number; readonly y: number }
    }>>>
  }
  readonly collapsed?: boolean
  /** Playback presentation only; absent preferences default to true. */
  readonly video?: { readonly loop: boolean; readonly muted: boolean; readonly autoplay: boolean }
  /** Chosen schema widget representation id per input/value key. */
  readonly views?: Readonly<Record<string, string>>
  /**
   * Height in lines of each multiline text box the user resized, by
   * input/value key. Absent = the height the widget declares.
   */
  readonly textLines?: Readonly<Record<string, number>>
  /** Estimate answered by hand, keyed by the concrete instance path and count field. */
  readonly listCountAnswers?: Readonly<Record<string, number>>
  /** The open node's preview is folded to its caption row. */
  readonly previewFolded?: boolean
  /** Preview height in canvas units, independent of the node's other rows. */
  readonly previewHeight?: number
  /**
   * A minimized node's preview was opened by its caption. Minimized nodes
   * start folded; minimizing or restoring clears this.
   */
  readonly minimizedPreviewOpen?: boolean
  /**
   * Per-section collapse OVERRIDES by section id. Absent = the schema's
   * collapsedByDefault. An override record (not a plain collapsed list) so a
   * default-collapsed section can also be explicitly expanded.
   */
  readonly sections?: Readonly<Record<string, { readonly collapsed: boolean }>>
  /** Fold state by the flattened id of a line's first field; absent means folded. */
  readonly lines?: Readonly<Record<string, { readonly folded: boolean }>>
  /**
   * Per-editor fold OVERRIDES by value key, for editors shown in the node.
   * Absent = the declaration's starting state (folded unless it declares
   * `unfolded`; a growing group's members always start folded).
   */
  readonly editors?: Readonly<Record<string, { readonly unfolded: boolean }>>
  /** Per-curve histogram visibility overrides; a connected input always stays visible. */
  readonly histogramVisibility?: Readonly<Record<string, boolean>>
  /**
   * Height in canvas units of each unfolded editor's picture the user
   * dragged, by value key. Absent = the editor's own picture height.
   */
  readonly pictureHeights?: Readonly<Record<string, number>>
  readonly color?: string
  readonly ext?: ExtData
}

/** A count field is answered independently in each concrete instance. */
export const listCountAnswerKey = (instancePath: readonly string[], input: string): string =>
  JSON.stringify([instancePath, input])

/** A visual grouping rectangle. Membership is stored separately in its graph view. */
export interface GroupViewState {
  readonly id: string
  readonly title: string
  readonly bounds: { readonly x: number; readonly y: number; readonly width: number; readonly height: number }
  readonly color?: string
  readonly ext?: ExtData
}

/** Geometry of one reroute junction (topology lives in GraphDef.reroutes). */
export interface RerouteViewState {
  readonly position: Vec2
  readonly ext?: ExtData
}

/** Which side of a subgraph definition's boundary a pseudo-node shows. */
export type BoundarySide = 'inputs' | 'outputs'

/**
 * Geometry of one boundary pseudo-node (the node-like Inputs/Outputs panels
 * shown while editing a subgraph definition). Pure view state: the panels
 * themselves are derived from `GraphDef.boundary` at scene-build time and
 * are never NodeData. Older documents can omit positions: their content-bound
 * defaults are stored with the first graph edit, never merely by opening.
 */
export interface BoundaryNodeViewState {
  readonly position: Vec2
  /** Measured width at this position; Inputs keeps its pin-side edge as rows grow. */
  readonly width?: number
  readonly ext?: ExtData
}

/** Each canvas item has at most one immediate containing group. */
export interface GroupMembership {
  readonly nodes: Readonly<Record<string, string>>
  readonly reroutes: Readonly<Record<string, string>>
  readonly groups: Readonly<Record<string, string>>
  readonly boundary: Readonly<Record<string, string>>
}

/** Per-graph-definition view data. Key: graph def id. */
export interface GraphViewState {
  /** Key: node id. */
  readonly nodes: Readonly<Record<string, NodeViewState>>
  /** Key: reroute id. */
  readonly reroutes?: Readonly<Record<string, RerouteViewState>>
  /** Key: group id. */
  readonly groups?: Readonly<Record<string, GroupViewState>>
  /** Absent only in older workflows, initialized from geometry on their first edit. */
  readonly groupMembership?: GroupMembership
  /**
   * Group id allocation cursor (never-reuse, like surfaceSeq): group ids
   * outlive their groups in surface bindings, so a removed group's id must
   * never be reminted onto an unrelated group. Monotonic across undo.
   */
  readonly groupSeq?: number
  /** Named wires hidden while their endpoint names remain visible. */
  readonly collapsedNets?: readonly string[]
  /** Legacy guide display; loading moves these nets into collapsedNets and clears this list. */
  readonly guideNets?: readonly string[]
  /** Boundary pseudo-node positions (subgraph definitions only). */
  readonly boundary?: Readonly<Partial<Record<BoundarySide, BoundaryNodeViewState>>>
  /** Body-local wall pin heights retained when their last binding is disconnected. */
  readonly boundaryPinHeights?: Readonly<Partial<Record<BoundarySide, Readonly<Record<string, number>>>>>
  /**
   * The Inputs panel's editors shown in the panel (subgraph definitions
   * only), by field value key: which are folded out and the picture heights
   * the user dragged. Kept apart from the panel's position, which older
   * documents store only with their first edit, and not shared with the
   * subgraph node outside. Absent = folded, at the editor's own height.
   */
  readonly inputsPanel?: {
    readonly sections?: Readonly<Record<string, { readonly collapsed: boolean }>>
    readonly editors?: Readonly<Record<string, { readonly unfolded: boolean }>>
    readonly pictureHeights?: Readonly<Record<string, number>>
  }
  readonly ext?: ExtData
}

/**
 * A saved camera: RTS-style numbered view shortcut. Captures WHERE the user
 * was looking - the subgraph drill-in context (definition stack + instance
 * path, so a bookmark inside one occurrence of a twice-instantiated def
 * restores THAT occurrence) and the viewport. Pure view state: jumping or
 * saving never touches semantic graph data.
 */
interface ViewBookmarkBase {
  /** Graph definition drill-in path; first entry is the document root. */
  readonly graphStack: readonly string[]
  /** Instance node ids navigated through (one per stack entry beyond root). */
  readonly instancePath: readonly string[]
  readonly ext?: ExtData
}

/** Saved world rectangle (current format), or a legacy raw canvas transform. */
export type ViewBookmark = ViewBookmarkBase & (
  | {
      readonly view: { readonly x: number; readonly y: number; readonly width: number; readonly height: number }
      readonly viewport?: never
    }
  | {
      readonly viewport: { readonly x: number; readonly y: number; readonly scale: number }
      readonly view?: never
    }
)

export interface ViewState {
  readonly graphs: Readonly<Record<string, GraphViewState>>
  /** Junction positions keyed by their concrete occurrence owner, in body coordinates. */
  readonly occurrenceReroutes?: Readonly<Record<string, Readonly<Record<string, RerouteViewState>>>>
  /** Control surface placement (panel positions etc.). */
  readonly surfaces?: Readonly<Record<string, JsonObject>>
  /** Numbered camera shortcuts. Key: slot "1".."10". */
  readonly bookmarks?: Readonly<Record<string, ViewBookmark>>
  readonly ext?: ExtData
}

// ---------------------------------------------------------------------------
// Environment stamp
// ---------------------------------------------------------------------------

/**
 * Provenance of one pack in the producing environment, mirrored 1:1 from
 * the backend's /api/nodes packs-table provenance fields. All optional:
 * omission means "not pinned" (dev --pack installs), never null.
 */
export interface EnvironmentPackStamp {
  /** Registry release semver; absent for unpublished local/git installs. */
  readonly version?: string
  /** 'sha256:<hex>' - the real pin for managed installs. */
  readonly artifactDigest?: string
  /** 'registry' | 'git:<url>@<commit>' | 'local:<path>'. */
  readonly source?: string
  readonly publisher?: string
}

/** One used node type's identity in the producing environment. */
export interface EnvironmentNodeStamp {
  /** Owning pack id at stamp time (host-attributed, never self-claimed). */
  readonly pack?: string
  /** Declared input names retained for display when the node type is unavailable. */
  readonly inputLabels?: Readonly<Record<string, string>>
  /**
   * The backend's schema_signature content hash (computational interface
   * only). Opaque: compared for equality, never parsed.
   */
  readonly signature: string
}

/**
 * Record of the environment that produced this document, stamped from live
 * /api/nodes data at save time. Absence is fully valid and never blocks
 * loading or execution. A replacement rule may require a recorded signature
 * before converting values from a retired node. The stamp is outside the
 * execution-semantic hash (which covers exactly the `graphs` subtree).
 * Used-only: it names only packs and node types this document actually
 * instantiates. Also powers drift diagnostics and environment reproduction.
 */
export interface EnvironmentStamp {
  /** Backend identity at stamp time (/api/nodes "dinkster" header). */
  readonly dinkster?: { readonly version: string; readonly schemaWire: number }
  /** Frontend build that performed the stamping. */
  readonly frontend?: { readonly version: string }
  /** Used packs only. Key: pack id. */
  readonly packs: Readonly<Record<string, EnvironmentPackStamp>>
  /** Used node types only. Key: node type id. */
  readonly nodes: Readonly<Record<string, EnvironmentNodeStamp>>
}

// ---------------------------------------------------------------------------
// Document root
// ---------------------------------------------------------------------------

export interface WorkflowDocument {
  /** Discriminator + version for the migration pipeline. */
  readonly format: 'dinkster-workflow'
  readonly formatVersion: number
  /** Stable across saves of the same logical workflow; used to match executions to tabs. */
  readonly lineage: LineageId
  /** The root graph definition id (must exist in `graphs`). */
  readonly root: GraphDefId
  /** All graph definitions: the root graph + subgraph definitions. Key: def id. */
  readonly graphs: Readonly<Record<string, GraphDef>>
  /**
   * Sparse occurrence-local link/suppression overlays. Keys are canonical
   * occurrenceKey(owner) values; validators regenerate rather than parse.
   */
  readonly occurrenceTopologies?: Readonly<Record<string, OccurrenceTopology>>
  /** Stored list-count fields, keyed by occurrenceKey(owner). */
  readonly occurrenceListCounts?: Readonly<Record<string, OccurrenceListCounts>>
  readonly surfaces?: Readonly<Record<string, ControlSurfaceData>>
  /**
   * Saved surface id allocation cursor. Retained even without a surface
   * editor so restoring that editor cannot reuse an earlier identity.
   */
  readonly surfaceSeq?: number
  /** View state - excluded from the execution-semantic hash. */
  readonly view: ViewState
  /**
   * Producing-environment record (advisory; refreshed on save, sanitized
   * with warn-and-drop on load - a malformed stamp never blocks loading).
   */
  readonly environment?: EnvironmentStamp
  /**
   * Workflow-wide live-preview override (absent = follow the app's global
   * setting). Per-node `previews` overrides win over this. Excluded from
   * the semantic hash.
   */
  readonly previews?: PreviewMode
  /** Opt-in reduced picture/mask storage; absent means full precision. */
  readonly imageStorageFloat16?: boolean
  readonly meta?: {
    readonly title?: string
    readonly description?: string
    readonly created?: string // ISO 8601
    readonly modified?: string
    readonly ext?: ExtData
  }
  readonly ext?: ExtData
}
