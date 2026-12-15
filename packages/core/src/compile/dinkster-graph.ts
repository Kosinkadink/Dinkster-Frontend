/**
 * Native Dinkster graph wire (POST /api/jobs `graph`) with first-class regions.
 *
 * This module is the ONE place the native graph wire shape is understood
 * on our side - the same quarantine
 * rule as schema/dinkster-wire.ts for the schema wire. It owns:
 *
 * - The wire TYPES: a graph is {nodes: {id: entry}} where an entry is either
 *   a plain node ({nodeType, inputs}) or a region ({region: {...}}) carrying
 *   kind (map|fold|while), ports (TypeExpr wire), elementPorts/statePorts,
 *   binding (zip default | cross | broadcast), outer inputs, a nested BODY graph
 *   (recursion point - regions nest arbitrarily), outputs (gather|state|flatten),
 *   maxIterations, and continueSource. Body links read region ports through
 *   the reserved pseudo-node '$region'.
 * - The TypeExpr ENCODER (inverse of typeExprFromDinksterWire): region port
 *   declarations put type expressions ON the wire, so lowering needs
 *   model -> wire, not just wire -> model.
 * - A structural VALIDATOR mirroring the backend's document-time region
 *   checks (dinkster_graph.validate), code-for-code, so a bad graph is caught
 *   and anchored client-side BEFORE submit instead of bouncing off the
 *   server. Frontend codes are namespaced per house style
 *   ('dinksterGraph.regionShape' here vs 'region-shape' from the server); the
 *   server-reject path (rejectionDiagnostics) keeps its 'validation.*'
 *   prefix - both carry the same data.nodeId nested-path anchor.
 *
 * The validator always checks wire structure. Compile may additionally pass
 * occurrence-local elaborated interface facts so it can mirror the backend's
 * runtime-resolvability, plain-literal, and selector-in-region admission rules
 * without resolving generic backend types from the wire or trusting value
 * stamps as producer types.
 *
 * Runtime iteration ids ('r[3]/node') and diagnostic body paths ('r/add')
 * are the OTHER side of this contract, owned by events/dinkster.ts
 * (parseDinksterRuntimePath); the '/'-joined paths this validator anchors with
 * parse mechanically there because '/', '[' and ']' are banned in node ids -
 * enforced by the backend at wire decode and mirrored here as
 * 'dinksterGraph.invalidNodeId'.
 */

import { diag, type Diagnostic, type DiagnosticAnchor } from '../diagnostics.js'
import { messageName, messageParts, messagePlainText } from '../message-names.js'
import { isValidExecutionTarget, normalizeExecutionTarget, type Json } from '../format/document.js'
import type { PortRef } from '../ids.js'
import { canonicalTypeIdOf, parseAssetTypeId, parseListTypeId, parseStreamTypeId, type NodeSchema, type TypeExpr } from '../schema/model.js'
import { typeExprFromDinksterWire } from '../schema/dinkster-wire.js'
import { isCanonicalUnsafeInteger } from '../schema/numeric-step.js'

// ---------------------------------------------------------------------------
// Wire types
// ---------------------------------------------------------------------------

/** Reserved body pseudo-node: body links read region ports through it. */
export const DINKSTER_REGION_PSEUDO_NODE = '$region'
export const DINKSTER_SEEDS_PSEUDO_NODE = '$seeds'

/** Characters banned in document node ids at every nesting level (95106fd). */
export const DINKSTER_NODE_ID_FORBIDDEN = /[/[\]]/

/** A link input value: {$link: {node, output}} by OUTPUT ID. */
export interface DinksterLinkWire {
  readonly $link: { readonly node: string; readonly output: string }
}

/**
 * A typed-literal input value: {$typed: {type, value}} - the second reserved
 * input marker beside $link. The stamp names the concrete
 * runtime type id (same vocabulary workers wrap with: 'INT',
 * 'list<INT>', ...) the engine wraps "value" with, so a literal can
 * feed a destination whose declared type does not resolve to a runtime id.
 * EMISSION RULE: emit into non-concrete destinations, AND into concrete
 * destinations exactly when the value's runtime type is an asset source
 * (asset<T> / list<asset<T>>) that DIFFERS from the declared type - the
 * stamp is what routes the literal through the backend's coercion planner
 * (decode/lift/merge) instead of wrapping refs raw as the declared type.
 * Plain literals stay canonical everywhere else, so a pre-form server
 * (which passes unknown marker dicts through as plain literals) can never
 * silently accept a stamp as a value; asset stamps only arise from v12+
 * schemas, which imply typed-literal support.
 * A type alias, not an interface: staged prompt values are Json, and only
 * object-literal aliases satisfy JsonObject's index signature.
 */
export type DinksterTypedLiteralWire = {
  readonly $typed: { readonly type: string; readonly value: Json }
}

/**
 * The stamped {type, value} when `v` is a typed-literal marker, else
 * undefined (the ONE parser, inverse of typedLiteralWire): re-lowering
 * paths (widget taps reading staged inputs) recover the value's true
 * runtime type from the stamp instead of double-wrapping.
 */
export const parseTypedLiteralWire = (v: Json): { readonly type: string; readonly value: Json } | undefined => {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) return undefined
  const t = (v as Record<string, unknown>)['$typed']
  if (typeof t !== 'object' || t === null || Array.isArray(t)) return undefined
  const { type, value } = t as Record<string, unknown>
  return typeof type === 'string' && value !== undefined ? { type, value: value as Json } : undefined
}

/**
 * The /api/nodes dinkster.graphFeatures flag advertising typed-literal decode
 * support. Absent flag = the server does not decode $typed; HOLD the
 * lowering (feature detection is additive, no schema wire bump).
 */
export const DINKSTER_GRAPH_FEATURE_TYPED_LITERAL = 'typedLiteral'

/**
 * The /api/nodes graph feature advertising the `{"$absent": {"reason"}}`
 * input marker: a wire that gives nothing, which the receiving input's
 * on_absent policy then decides. Absent flag = leave the input out instead.
 */
export const DINKSTER_GRAPH_FEATURE_ABSENT_INPUT = 'absentInput'

/** Build the `$absent` input marker (the ONE constructor). */
export const absentInputWire = (reason: string): Json => ({ $absent: { reason } })

/** True when `v` is an `$absent` marker: not a literal, so it needs no runtime type. */
export const isAbsentInputWire = (v: Json): boolean =>
  typeof v === 'object' && v !== null && !Array.isArray(v) && Object.keys(v).length === 1 && '$absent' in v

/** The /api/nodes graph feature advertising lossless unsafe INT literals. */
export const DINKSTER_GRAPH_FEATURE_DECIMAL_INT = 'decimalInt'

/** The /api/nodes graph feature advertising first-class region execution. */
export const DINKSTER_GRAPH_FEATURE_REGIONS = 'regions'
export const DINKSTER_GRAPH_FEATURE_SEED_FIELDS = 'seedFields'

/** Build the canonical typed-literal marker (the ONE constructor). */
export const typedLiteralWire = (type: string, value: Json): DinksterTypedLiteralWire =>
  ({ $typed: { type, value } })

/** Lossless graph form for a INT literal outside JavaScript's safe range. */
export type DinksterDecimalIntegerWire = {
  readonly $int: string
}

export const parseDecimalIntegerWire = (value: Json): string | undefined => {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return undefined
  const object = value as Record<string, Json>
  const keys = Object.keys(object)
  return keys.length === 1 && keys[0] === '$int' && isCanonicalUnsafeInteger(object['$int'])
    ? object['$int'] as string
    : undefined
}

export const decimalIntegerWire = (value: string): DinksterDecimalIntegerWire => ({ $int: value })

/** An input value: a link, typed value, exact integer, or literal passed through verbatim. */
export type DinksterInputWire = DinksterLinkWire | DinksterTypedLiteralWire | DinksterDecimalIntegerWire | Json

export interface DinksterNodeEntryWire {
  readonly nodeType: string
  readonly inputs: Readonly<Record<string, DinksterInputWire>>
  /** Wired constants inlined by the compiler must not derive a receiver's seed. */
  readonly fixedSeedInputs?: readonly string[]
  readonly outputMembers?: Readonly<Record<string, readonly string[]>>
  /**
   * Stored DynamicCombo and DynamicSlot choices, sibling of inputs. Omitted
   * when empty; the backend elaborates the node's effective interface from
   * these choices alone (type-blind, deterministic).
   */
  readonly slotVariants?: Readonly<Record<string, string>>
}

export type DinksterRegionKind = 'map' | 'fold' | 'while' | 'repeat'
export type DinksterRegionBinding = 'zip' | 'cross' | 'broadcast'
export type DinksterRegionOutputMode = 'gather' | 'compact' | 'state' | 'flatten' | 'last'

export interface DinksterRegionOutputWire {
  readonly source: { readonly node: string; readonly output: string }
  /** Default 'gather' when omitted. */
  readonly mode?: DinksterRegionOutputMode
}

export interface DinksterRegionWire {
  readonly kind: DinksterRegionKind
  readonly countPort?: string
  readonly untilSource?: { readonly node: string; readonly output: string }
  /** Port id -> TypeExpr wire (the same shape the schema wire uses). */
  readonly ports: Readonly<Record<string, Json>>
  /** Ports bound one element per iteration (outer side expects list<T>). Default []. */
  readonly elementPorts?: readonly string[]
  /** Ports chained iteration-to-iteration (fold/while). Default []. */
  readonly statePorts?: readonly string[]
  /** Element binding: zip, cross, or repeat-last broadcast. Omitted = 'zip'. */
  readonly binding?: DinksterRegionBinding
  /** Outer inputs, one per declared port: links or literals like node inputs. */
  readonly inputs: Readonly<Record<string, DinksterInputWire>>
  /** Nested body graph - the recursion point; bodies nest arbitrarily. */
  readonly body: DinksterGraphWire
  readonly outputs: Readonly<Record<string, DinksterRegionOutputWire>>
  /** Mandatory on while; caps binding count on map/fold. */
  readonly maxIterations?: number
  /** Body output that decides iteration N+1 (while only). */
  readonly continueSource?: { readonly node: string; readonly output: string }
  /** Body occurrence cache policy. Omitted = 'reuse'. */
  readonly cachePolicy?: 'reuse' | 'rerun'
  /** Region execution target ('auto' | 'local' | '@machine' | '@pool'). */
  readonly executionTarget?: string
}

export interface DinksterRegionEntryWire {
  readonly region: DinksterRegionWire
}

export type DinksterGraphEntryWire = DinksterNodeEntryWire | DinksterRegionEntryWire

export interface DinksterGraphWire {
  readonly nodes: Readonly<Record<string, DinksterGraphEntryWire>>
  readonly seedFields?: Readonly<Record<string, {
    readonly node: string
    readonly nodeType: string
    readonly input: string
    readonly value: Json
    readonly context?: Readonly<Record<string, DinksterNodeEntryWire>>
  }>>
}

export const isDinksterRegionEntry = (e: DinksterGraphEntryWire): e is DinksterRegionEntryWire =>
  'region' in e

/** Narrow an input value to a link. The one place '$link' is sniffed. */
export const asDinksterLink = (v: DinksterInputWire): DinksterLinkWire['$link'] | undefined => {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) return undefined
  const link = (v as { $link?: unknown }).$link
  if (typeof link !== 'object' || link === null) return undefined
  const l = link as { node?: unknown; output?: unknown }
  return typeof l.node === 'string' && typeof l.output === 'string'
    ? { node: l.node, output: l.output }
    : undefined
}

// ---------------------------------------------------------------------------
// TypeExpr encoder (inverse of typeExprFromDinksterWire)
// ---------------------------------------------------------------------------

/**
 * Encode a model TypeExpr as its wire shape. Returns undefined for
 * expressions the wire cannot carry: the backend bans list type ids inside
 * union members and variable allowlists (atoms only - constructor smuggling
 * is rejected at construction), so those encode to nothing rather than to a
 * wire the server would reject.
 */
export function typeExprToDinksterWire(t: TypeExpr): Json | undefined {
  switch (t.kind) {
    case 'concrete':
      // One-representation invariant: a structured type is {kind:'list'} /
      // {kind:'asset'}, never a concrete named 'list<...>'/'asset<...>'.
      // Refuse to smuggle one onto the wire.
      return parseListTypeId(t.name) === undefined && parseAssetTypeId(t.name) === undefined && parseStreamTypeId(t.name) === undefined
        ? { kind: 'concrete', types: [t.name] }
        : undefined
    case 'union':
      return t.names.length >= 2 &&
        t.names.every((n) => parseListTypeId(n) === undefined && parseAssetTypeId(n) === undefined && parseStreamTypeId(n) === undefined)
        ? { kind: 'union', types: [...t.names] }
        : undefined
    case 'wildcard':
      return { kind: 'wildcard' }
    case 'record': {
      const fields: Json[] = []
      for (const field of t.fields) {
        const type = typeExprToDinksterWire(field.type)
        if (type === undefined) return undefined
        fields.push({ id: field.id, name: field.name, type, optional: field.optional,
          ...(field.default !== undefined ? { default: field.default as Json } : {}) })
      }
      return { kind: 'record', types: [t.name], fields,
        ...(t.templateId !== undefined ? { templateId: t.templateId } : {}) }
    }
    case 'record_field':
      return { kind: 'record_field', input: t.input, index: t.index }
    case 'tuple_element': {
      const element = t.element === undefined ? undefined : typeExprToDinksterWire(t.element)
      return { kind: 'tuple_element', ...(t.input !== undefined ? { input: t.input } : element !== undefined ? { element } : {}), index: t.index }
    }
    case 'tuple': {
      const elements = t.elements.map(typeExprToDinksterWire)
      return elements.some((element) => element === undefined) ? undefined : { kind: 'tuple', elements: elements as Json[] }
    }
    case 'variable': {
      if (t.templateId === '') return undefined
      if (t.allowedTypes === undefined || t.allowedTypes.length === 0)
        return { kind: 'variable', templateId: t.templateId }
      const names: string[] = []
      for (const allowed of t.allowedTypes) {
        const name = canonicalTypeIdOf(allowed)
        // Allowlist entries must be ATOMS: closed non-parametric concrete names.
        if (name === undefined || allowed.kind !== 'concrete' || parseListTypeId(name) !== undefined || parseAssetTypeId(name) !== undefined || parseStreamTypeId(name) !== undefined)
          return undefined
        names.push(name)
      }
      return { kind: 'variable', templateId: t.templateId, types: names }
    }
    case 'list':
    case 'asset':
    case 'stream': {
      const element = typeExprToDinksterWire(t.element)
      return element === undefined ? undefined : { kind: t.kind, element }
    }
  }
}

// ---------------------------------------------------------------------------
// Structural validator
// ---------------------------------------------------------------------------

const REGION_KINDS: ReadonlySet<string> = new Set(['map', 'fold', 'while', 'repeat'])
const OUTPUT_MODES: ReadonlySet<string> = new Set(['gather', 'compact', 'state', 'flatten', 'last'])

export interface DinksterGraphValidationNode {
  readonly anchor: DiagnosticAnchor
  /** The node's title as the workflow shows it. */
  readonly title?: string
  readonly inputTypes: Readonly<Record<string, TypeExpr>>
  readonly inputPorts: Readonly<Record<string, PortRef>>
  readonly outputTypes: Readonly<Record<string, TypeExpr>>
  readonly outputPorts: Readonly<Record<string, PortRef>>
  readonly residentAffinity?: NodeSchema['residentAffinity']
  readonly unavailableReason?: string
}

export type DinksterGraphValidationContext = ReadonlyMap<string, DinksterGraphValidationNode>

/** '/'-joined nested path ('r/add') - the backend's diagnostic anchor shape. */
const joinPath = (prefix: string, id: string): string => (prefix === '' ? id : `${prefix}/${id}`)

/** True when `path` names an existing top-level or region-nested node/region in `graph`. */
export function hasDinksterGraphPath(graph: DinksterGraphWire, path: string): boolean {
  if (path === '') return false
  const parts = path.split('/')
  let current: DinksterGraphWire = graph
  for (let i = 0; i < parts.length; i += 1) {
    const seg = parts[i]!
    if (seg === '' || !Object.hasOwn(current.nodes, seg)) return false
    const entry = current.nodes[seg]!
    if (i < parts.length - 1) {
      if (!isDinksterRegionEntry(entry)) return false
      current = entry.region.body
    }
  }
  return true
}

/**
 * Resolve the effective worker target for a nested node path ('r/inner/n0')
 * by walking from most-specific path up to its enclosing regions/ancestors.
 * An explicit `'auto'` on an inner path clears any outer target.
 */
export function resolveHierarchicalPlacement(
  path: string,
  placement: Readonly<Record<string, string>>,
  regionTargets?: ReadonlyMap<string, string>,
): string | undefined {
  let current = path
  while (true) {
    if (Object.hasOwn(placement, current)) {
      return normalizeExecutionTarget(placement[current])
    }
    if (regionTargets?.has(current)) {
      return normalizeExecutionTarget(regionTargets.get(current))
    }
    const slash = current.lastIndexOf('/')
    if (slash < 0) return undefined
    current = current.slice(0, slash)
  }
}

const TRANSFERABLE_BOUNDARY_TYPES: ReadonlySet<string> = new Set([
  'IMAGE', 'MASK', 'LATENT', 'AUDIO', 'VIDEO', 'CONDITIONING',
  'INT', 'FLOAT', 'STRING', 'BOOLEAN', 'COMBO', 'ASSET',
  'JSON', 'BYTES', 'MESH', 'VOXEL', 'POINT_CLOUD', 'CAMERA', 'TRACKS', 'KEYPOINTS',
])

const HARD_MACHINE_RESIDENT_TYPES: readonly string[] = [
  'MODEL', 'CLIP', 'VAE', 'CONTROL_NET', 'CLIP_VISION',
  'HOOKS', 'GLIGEN', 'STYLE_MODEL', 'UPSCALE_MODEL',
  'PHOTOMAKER', 'TAESD', 'LORA_MODEL', 'ADAPTER',
]

function holdsMachineResidentValue(type: TypeExpr, affinityTypes?: readonly string[]): boolean {
  if (type.kind === 'asset') return false
  const extra = (affinityTypes ?? []).filter((t) => !TRANSFERABLE_BOUNDARY_TYPES.has(t))
  const candidates = extra.length === 0 ? HARD_MACHINE_RESIDENT_TYPES : [...HARD_MACHINE_RESIDENT_TYPES, ...extra]
  return mayHoldResident(type, candidates)
}

const anchorData = (
  context: DinksterGraphValidationContext | undefined,
  nodeId: string,
  inputId?: string,
  side: 'input' | 'output' = 'input',
) => {
  const node = context?.get(nodeId)
  const port = inputId === undefined || node === undefined
    ? undefined
    : (side === 'input' ? node.inputPorts : node.outputPorts)[inputId]
  return {
    ...(node !== undefined ? { anchor: { ...node.anchor, ...(port !== undefined ? { port } : {}) } } : {}),
    data: { nodeId, ...(inputId !== undefined ? { inputId } : {}) },
  }
}

/**
 * Native graph validation mirroring the backend checks listed below (backend
 * code in parentheses). Schema-owned checks run only when compile supplies
 * occurrence-local validation context:
 *
 * - dinksterGraph.invalidNodeId  (invalid-node-id): empty id or '/[]' at any level
 * - dinksterGraph.reservedNodeId (reserved-node-id): a node named '$region'
 * - dinksterGraph.regionShape    (region-shape): profile violations - kind,
 *   element/state port counts, binding, continueSource/maxIterations rules,
 *   malformed port type expressions, element/state overlap
 * - dinksterGraph.undeclaredPort (undeclared-port): inputs/elementPorts/
 *   statePorts naming ports not declared, and body '$region' links to
 *   undeclared ports
 * - dinksterGraph.missingInput   (missing-input): a declared port with no outer input
 * - dinksterGraph.stateChain     (state-chain): state port without a same-id
 *   state-mode output, or state-mode output without a same-id state port
 * - dinksterGraph.gatherNonConcrete (gather-nonconcrete): gather element type
 *   is not runtime-resolvable
 * - dinksterGraph.flattenNonList (flatten-non-list): flatten source is scalar
 * - dinksterGraph.flattenNonConcrete (flatten-nonconcrete): flatten list type
 *   is not runtime-resolvable
 * - dinksterGraph.literalOnNonConcrete (literal-on-nonconcrete): a plain
 *   literal targets a non-runtime-resolvable input
 * - dinksterGraph.danglingOutput (dangling-output): region output source or
 *   continueSource naming a missing body node (or, for a region source, an
 *   output the source region does not declare)
 * - dinksterGraph.cycle          (cycle): per-scope link cycle, body-aware
 *
 * Diagnostics carry data.nodeId = the '/'-joined nested path and data.inputId
 * where one anchors - the exact shape server validation rejects use, so UI
 * affordances key identically on both.
 */
export function validateDinksterGraph(
  graph: DinksterGraphWire,
  context?: DinksterGraphValidationContext,
  placement: Readonly<Record<string, string>> = {},
): readonly Diagnostic[] {
  const out: Diagnostic[] = []
  validateScope(graph, '', undefined, context, out)
  if (context !== undefined) validateResidency(graph, context, out, placement)
  return out
}

function mayHoldResident(type: TypeExpr, types: readonly string[]): boolean {
  switch (type.kind) {
    case 'concrete': return types.includes(type.name)
    case 'union': return type.names.some((name) => types.includes(name))
    case 'list':
    case 'stream': return mayHoldResident(type.element, types)
    case 'tuple': return type.elements.some((element) => mayHoldResident(element, types))
    case 'record': return type.fields.some((field) => mayHoldResident(field.type, types))
    case 'variable': return type.allowedTypes?.some((element) => mayHoldResident(element, types)) ?? false
    case 'tuple_element': return type.element !== undefined && mayHoldResident(type.element, types)
    default: return false
  }
}

function validateResidency(
  graph: DinksterGraphWire,
  context: DinksterGraphValidationContext,
  out: Diagnostic[],
  placement: Readonly<Record<string, string>>,
): void {
  type Endpoint = { node: string; output: string }
  const key = (source: Endpoint): string => JSON.stringify([source.node, source.output])
  const aliases = new Map<string, Endpoint[]>()
  const inputs: { consumer: string; input: string; source: Endpoint }[] = []
  const nodes = new Map<string, DinksterNodeEntryWire>()
  const regionTargets = new Map<string, string>()
  const collect = (current: DinksterGraphWire, prefix: string): void => {
    const sourceAt = (source: Endpoint): Endpoint => ({ ...source, node: joinPath(prefix, source.node) })
    for (const [id, entry] of Object.entries(current.nodes)) {
      const path = joinPath(prefix, id)
      if (isDinksterRegionEntry(entry)) {
        const region = entry.region
        if (region.executionTarget !== undefined) regionTargets.set(path, region.executionTarget)
        const bodySource = (source: Endpoint): Endpoint => ({ ...source, node: joinPath(path, source.node) })
        for (const port of Object.keys(region.ports)) {
          const sources: Endpoint[] = []
          const initial = asDinksterLink(region.inputs[port] ?? null)
          if (initial !== undefined) sources.push(sourceAt(initial))
          const state = region.outputs[port]
          if (region.statePorts?.includes(port) && state !== undefined) sources.push(bodySource(state.source))
          aliases.set(key({ node: joinPath(path, DINKSTER_REGION_PSEUDO_NODE), output: port }), sources)
        }
        for (const [output, exported] of Object.entries(region.outputs)) {
          const sources = [bodySource(exported.source)]
          const initial = asDinksterLink(region.inputs[output] ?? null)
          if (exported.mode === 'state' && initial !== undefined) sources.push(sourceAt(initial))
          aliases.set(key({ node: path, output }), sources)
        }
        collect(region.body, path)
      } else {
        nodes.set(path, entry)
        for (const [input, value] of Object.entries(entry.inputs)) {
          const source = asDinksterLink(value)
          if (source !== undefined) inputs.push({ consumer: path, input, source: sourceAt(source) })
        }
      }
    }
  }
  collect(graph, '')
  const producers = (source: Endpoint, seen: ReadonlySet<string> = new Set()): Endpoint[] => {
    const id = key(source)
    if (seen.has(id)) return []
    const parents = aliases.get(id)
    return parents === undefined ? nodes.has(source.node) ? [source] : []
      : parents.flatMap((parent) => producers(parent, new Set([...seen, id])))
  }
  const edges: { producer: string; consumer: string; input: string }[] = []
  const crossMachineSeen = new Set<string>()
  for (const { consumer, input, source } of inputs) {
    for (const origin of producers(source)) {
      const producer = context.get(origin.node)
      const affinity = producer?.residentAffinity
      const sourceType = producer?.outputTypes[origin.output]
      if (sourceType !== undefined && holdsMachineResidentValue(sourceType, affinity?.types)) {
        const producerTarget = resolveHierarchicalPlacement(origin.node, placement, regionTargets)
        const consumerTarget = resolveHierarchicalPlacement(consumer, placement, regionTargets)
        if (producerTarget !== undefined && consumerTarget !== undefined && producerTarget !== consumerTarget) {
          const dedup = `${origin.node}\u0000${consumer}\u0000${input}`
          if (!crossMachineSeen.has(dedup)) {
            crossMachineSeen.add(dedup)
            const typeLabel = canonicalTypeIdOf(sourceType) ?? 'resident value'
            out.push(diag('error', 'compile', 'dinksterGraph.crossMachineResidentBoundary',
              `Machine-resident value '${typeLabel}' from '${origin.node}' (target '${producerTarget}') cannot cross into '${consumer}' (target '${consumerTarget}'); pass transferable media, latents, or conditioning across machine boundaries or co-locate both on the same target.`,
              anchorData(context, consumer, input)))
          }
          continue
        }
      }
      if (affinity !== undefined && sourceType !== undefined && mayHoldResident(sourceType, affinity.types)) {
        edges.push({ producer: origin.node, consumer, input })
      }
    }
  }
  const candidates = new Map([...nodes].map(([path, entry]) => {
    const preferred = resolveHierarchicalPlacement(path, placement, regionTargets)
    let routes = (context.get(path)?.residentAffinity?.routes ?? []).filter((route) =>
      preferred === undefined ? route.unplaced !== false : route.worker === preferred)
    const value = entry.inputs['provider']
    const provider = parseTypedLiteralWire(value as Json)?.value ?? value
    if (typeof provider === 'string' && routes.some((route) => route.provider !== undefined)) {
      routes = routes.filter((route) => route.provider === provider)
    } else if (provider === undefined && routes.some((route) => route.provider === 'builtin')) {
      routes = routes.filter((route) => route.provider === 'builtin')
    }
    return [path, routes] as const
  }))
  const components = new Map([...nodes.keys()].map((path) => [path, new Set([path])]))
  for (const { producer, consumer, input } of edges) {
    const sources = candidates.get(producer)!
    const targets = candidates.get(consumer)!
    const left = components.get(producer)!
    const right = components.get(consumer)!
    if (left === right || sources.length === 0 || targets.length === 0) continue
    const members = new Set([...left, ...right])
    let processes: Set<string> | undefined
    for (const member of members) {
      const choices = new Set(candidates.get(member)!.map((route) => route.process))
      processes = processes === undefined ? choices : new Set([...processes].filter((process) => choices.has(process)))
    }
    if (processes?.size === 0) {
      out.push(diag('error', 'compile', 'dinksterGraph.residentProcessBoundary',
        `Pack '${targets[0]!.pack}' cannot receive a resident value from pack '${sources[0]!.pack}' in another process; admit the pack to the shared inference process or use the owner's node through an engine-run node on a reference.`,
        anchorData(context, consumer, input)))
    } else {
      for (const member of members) components.set(member, members)
    }
  }
}

/** One nesting scope: a top-level graph or one region body. */
function validateScope(
  graph: DinksterGraphWire,
  prefix: string,
  /** Ports of the ENCLOSING region when this scope is a body ($region targets). */
  regionPorts: ReadonlySet<string> | undefined,
  context: DinksterGraphValidationContext | undefined,
  out: Diagnostic[],
): void {
  const ids = Object.keys(graph.nodes)
  const present = new Set(ids)

  for (const id of ids) {
    const path = joinPath(prefix, id)
    if (id === '' || DINKSTER_NODE_ID_FORBIDDEN.test(id)) {
      out.push(
        diag('error', 'compile', 'dinksterGraph.invalidNodeId', `node id '${id}' at '${path}' is empty or contains a banned character ('/', '[' or ']')`, anchorData(context, path)),
      )
    }
    if (id === DINKSTER_REGION_PSEUDO_NODE || id === DINKSTER_SEEDS_PSEUDO_NODE) {
      out.push(
        diag('error', 'compile', 'dinksterGraph.reservedNodeId', `'${id}' is reserved for engine-owned references and cannot name a node ('${path}')`, anchorData(context, path)),
      )
    }
    const entry = graph.nodes[id]!
    if (isDinksterRegionEntry(entry)) validateRegion(entry.region, path, context, out)

    const nodeContext = context?.get(path)
    if (nodeContext?.unavailableReason !== undefined) {
      out.push(diag('error', 'compile', 'dinksterGraph.nodeUnavailable',
        nodeContext.unavailableReason, anchorData(context, path)))
    }

    const inputs = isDinksterRegionEntry(entry) ? entry.region.inputs : entry.inputs
    for (const [inputId, value] of Object.entries(inputs)) {
      const link = asDinksterLink(value)
      if (link?.node === DINKSTER_SEEDS_PSEUDO_NODE && graph.seedFields?.[link.output] === undefined) {
        out.push(diag('error', 'compile', 'dinksterGraph.danglingSeedField', `${path}.${inputId}: seed field '${link.output}' does not exist in this body`, anchorData(context, path, inputId)))
      }
      const expected = nodeContext?.inputTypes[inputId]
      if (expected === undefined || asDinksterLink(value) !== undefined || isAbsentInputWire(value as Json) ||
          parseTypedLiteralWire(value as Json) !== undefined || parseDecimalIntegerWire(value as Json) !== undefined) continue
      if (canonicalTypeIdOf(expected) === undefined) {
        out.push(diag(
          'error',
          'compile',
          'dinksterGraph.literalOnNonConcrete',
          `${path}.${inputId}: literal has no concrete runtime type`,
          anchorData(context, path, inputId),
        ))
      }
    }

    // Body links to '$region' must name a declared port of the enclosing region.
    if (regionPorts !== undefined) {
      for (const [inputId, value] of Object.entries(inputs)) {
        const link = asDinksterLink(value)
        if (link?.node === DINKSTER_REGION_PSEUDO_NODE && link.output !== 'index' && !regionPorts.has(link.output)) {
          out.push(
            diag('error', 'compile', 'dinksterGraph.undeclaredPort', `'${path}' input '${inputId}' reads region port '${link.output}', which the enclosing region does not declare`, anchorData(context, path, inputId)),
          )
        }
      }
    }
  }

  detectCycle(graph, prefix, present, context, out)
}

function validateRegion(
  region: DinksterRegionWire,
  path: string,
  context: DinksterGraphValidationContext | undefined,
  out: Diagnostic[],
): void {
  const shape = (message: string, inputId?: string, side: 'input' | 'output' = 'input'): void => {
    out.push(diag('error', 'compile', 'dinksterGraph.regionShape', `region '${path}': ${message}`, anchorData(context, path, inputId, side)))
  }

  if (!REGION_KINDS.has(region.kind)) shape(`unknown kind '${String(region.kind)}'`)
  if (region.executionTarget !== undefined && !isValidExecutionTarget(region.executionTarget)) {
    shape('executionTarget must be a non-empty string without whitespace')
  }

  // Port declarations: every port type must be a decodable TypeExpr wire.
  const ports = new Set(Object.keys(region.ports))
  for (const [portId, typeWire] of Object.entries(region.ports)) {
    try {
      typeExprFromDinksterWire(typeWire)
    } catch (e) {
      shape(`port '${portId}' declares a malformed type expression: ${e instanceof Error ? e.message : String(e)}`, portId)
    }
  }

  const undeclared = (portId: string, role: string, inputId?: string): void => {
    out.push(
      diag('error', 'compile', 'dinksterGraph.undeclaredPort', `region '${path}': ${role} names port '${portId}', which is not declared in ports`, anchorData(context, path, inputId ?? portId)),
    )
  }

  const elementPorts = region.elementPorts ?? []
  const statePorts = region.statePorts ?? []
  for (const p of elementPorts) if (!ports.has(p)) undeclared(p, 'elementPorts')
  for (const p of statePorts) if (!ports.has(p)) undeclared(p, 'statePorts')
  const stateSet = new Set(statePorts)
  for (const p of elementPorts)
    if (stateSet.has(p)) shape(`port '${p}' is declared both element and state`, p)

  // Outer inputs: one per declared port, none beyond.
  for (const inputId of Object.keys(region.inputs)) {
    if (!ports.has(inputId)) undeclared(inputId, 'inputs', inputId)
  }
  for (const portId of ports) {
    if (!(portId in region.inputs)) {
      out.push(
        diag('error', 'compile', 'dinksterGraph.missingInput', `region '${path}': declared port '${portId}' has no input`, anchorData(context, path, portId)),
      )
    }
  }

  // Profile rules (map / fold / while).
  if (region.binding !== undefined && region.binding !== 'zip' && region.binding !== 'cross' && region.binding !== 'broadcast')
    shape(`unknown binding '${String(region.binding)}'; expected zip, cross, or broadcast`)
  if (region.cachePolicy !== undefined && region.cachePolicy !== 'reuse' && region.cachePolicy !== 'rerun')
    shape(`unknown cache policy '${String(region.cachePolicy)}'; expected reuse or rerun`)
  if (
    region.maxIterations !== undefined &&
    (!Number.isInteger(region.maxIterations) || region.maxIterations <= 0)
  )
    shape(`maxIterations must be a positive integer, got ${String(region.maxIterations)}`)

  switch (region.kind) {
    case 'repeat': {
      if ((region.countPort === undefined) === (elementPorts.length === 0)) shape('repeat requires either a count port or each-item ports')
      if (region.continueSource !== undefined || region.maxIterations !== undefined) shape('repeat does not take continueSource or maxIterations')
      if (region.countPort !== undefined) {
        const port = region.countPort
        if (!ports.has(port) || elementPorts.includes(port) || statePorts.includes(port)) shape('repeat count must be a declared, independent port', port)
        try {
          if (canonicalTypeIdOf(typeExprFromDinksterWire(region.ports[port])) !== 'INT') shape('repeat count must be a whole number', port)
        } catch { shape('repeat count must be a whole number', port) }
        const count = region.inputs[port]
        const decimal = parseDecimalIntegerWire((count ?? null) as Json)
        const integer = decimal !== undefined ? BigInt(decimal)
          : typeof count === 'number' && Number.isSafeInteger(count) ? BigInt(count) : undefined
        if (asDinksterLink(count ?? null) === undefined &&
            (integer === undefined || integer < (region.untilSource === undefined ? 0n : 1n))) {
          shape('repeat count must be a nonnegative whole number, or positive with until', port)
        }
      }
      break
    }
    case 'map':
      if (elementPorts.length === 0) shape('map requires at least one element port')
      if (statePorts.length > 0) shape('map does not take state ports')
      if (region.continueSource !== undefined) shape('map does not take a continueSource')
      break
    case 'fold':
      if (elementPorts.length === 0) shape('fold requires at least one element port')
      if (region.continueSource !== undefined) shape('fold does not take a continueSource')
      break
    case 'while':
      if (elementPorts.length > 0) shape('while does not take element ports')
      if (statePorts.length === 0) shape('while requires at least one state port')
      if (region.continueSource === undefined) shape('while requires a continueSource')
      if (region.maxIterations === undefined) shape('while requires maxIterations')
      if (region.binding === 'cross' || region.binding === 'broadcast')
        shape(`while rejects binding '${region.binding}'`)
      break
    default:
      break
  }

  // Outputs: existence in the body, mode/type validity, and state chaining.
  const bodyNodes = region.body.nodes
  const requireBodySource = (source: { node: string; output: string }, what: string, inputId?: string): void => {
    if (source.node === DINKSTER_SEEDS_PSEUDO_NODE && region.body.seedFields?.[source.output] !== undefined) return
    if (source.node === DINKSTER_REGION_PSEUDO_NODE) {
      if (source.output !== 'index' && !ports.has(source.output)) {
        out.push(
          diag('error', 'compile', 'dinksterGraph.danglingOutput', `region '${path}': ${what} references region port '${source.output}', which does not exist`, anchorData(context, path, inputId, 'output')),
        )
      }
      return
    }
    const producer = bodyNodes[source.node]
    if (producer === undefined) {
      out.push(
        diag('error', 'compile', 'dinksterGraph.danglingOutput', `region '${path}': ${what} references body node '${source.node}', which does not exist`, anchorData(context, path, inputId, 'output')),
      )
      return
    }
    // A region producer declares its outputs on the wire, so check those; a
    // plain node's outputs are schema-defined and out of structural scope.
    if (isDinksterRegionEntry(producer) && !(source.output in producer.region.outputs)) {
      out.push(
        diag('error', 'compile', 'dinksterGraph.danglingOutput', `${path}.${inputId}: body region ${source.node} has no output '${source.output}'`, anchorData(context, path, inputId, 'output')),
      )
    }
  }

  const stateOutputs = new Set<string>()
  for (const [outputId, output] of Object.entries(region.outputs)) {
    if (output.mode !== undefined && !OUTPUT_MODES.has(output.mode))
      shape(`output '${outputId}' has unknown mode '${String(output.mode)}'; expected gather, compact, state, flatten, or last`, outputId, 'output')
    requireBodySource(output.source, `output '${outputId}'`, outputId)
    const sourceType = bodyOutputType(region, output.source, path, context)
    if (output.mode === undefined || output.mode === 'gather' || output.mode === 'compact') {
      if (sourceType !== undefined && canonicalTypeIdOf(sourceType) === undefined) {
        out.push(diag('error', 'compile', 'dinksterGraph.gatherNonConcrete', `${path}.${outputId}: gathered output has no concrete runtime type`, anchorData(context, path, outputId, 'output')))
      }
    } else if (output.mode === 'flatten') {
      if (sourceType !== undefined && sourceType.kind !== 'list') {
        out.push(diag('error', 'compile', 'dinksterGraph.flattenNonList', `region '${path}': output '${outputId}' flattens a scalar body output; flatten requires a list-typed body output`, anchorData(context, path, outputId, 'output')))
      } else if (sourceType !== undefined && canonicalTypeIdOf(sourceType) === undefined) {
        out.push(diag('error', 'compile', 'dinksterGraph.flattenNonConcrete', `region '${path}': output '${outputId}' flattens a non-runtime-resolvable list type`, anchorData(context, path, outputId, 'output')))
      }
    } else if (output.mode === 'last' && sourceType !== undefined && canonicalTypeIdOf(sourceType) === undefined) {
      out.push(diag('error', 'compile', 'dinksterGraph.lastNonConcrete', `${path}.${outputId}: last output has no concrete runtime type`, anchorData(context, path, outputId, 'output')))
    }
    if (output.mode === 'state') {
      stateOutputs.add(outputId)
      if (!stateSet.has(outputId)) {
        out.push(
          diag('error', 'compile', 'dinksterGraph.stateChain', `region '${path}': state-mode output '${outputId}' has no matching state port of the same id`, anchorData(context, path, outputId, 'output')),
        )
      }
    }
  }
  for (const portId of stateSet) {
    if (!stateOutputs.has(portId)) {
      out.push(
        diag('error', 'compile', 'dinksterGraph.stateChain', `region '${path}': state port '${portId}' has no state-mode output of the same id to chain it forward`, anchorData(context, path, portId)),
      )
    }
  }

  if (region.continueSource !== undefined) requireBodySource(region.continueSource, 'continueSource')

  if (region.untilSource !== undefined) {
    if (region.kind !== 'repeat') shape('untilSource is only available on repeat')
    requireBodySource(region.untilSource, 'until')
    const type = bodyOutputType(region, region.untilSource, path, context)
    if (type !== undefined && canonicalTypeIdOf(type) !== 'BOOLEAN') shape('until must be yes or no')
  }

  // The body is a full nested scope: recurse with this region's ports bound.
  validateScope(region.body, path, ports, context, out)
}

/** Resolve only types declared by nested regions; plain-node outputs are schema-owned. */
function bodyOutputType(
  region: DinksterRegionWire,
  source: { readonly node: string; readonly output: string },
  path: string,
  context: DinksterGraphValidationContext | undefined,
): TypeExpr | undefined {
  if (source.node === DINKSTER_SEEDS_PSEUDO_NODE && region.body.seedFields?.[source.output] !== undefined) return { kind: 'concrete', name: 'INT' }
  if (source.node === DINKSTER_REGION_PSEUDO_NODE) {
    if (source.output === 'index') return { kind: 'concrete', name: 'INT' }
    const port = region.ports[source.output]
    if (port === undefined) return undefined
    try {
      return typeExprFromDinksterWire(port)
    } catch {
      return undefined
    }
  }
  const producer = region.body.nodes[source.node]
  if (producer === undefined) return undefined
  if (!isDinksterRegionEntry(producer)) return context?.get(joinPath(path, source.node))?.outputTypes[source.output]
  const output = producer.region.outputs[source.output]
  if (output === undefined) return undefined
  if (output.mode === 'state') {
    const port = producer.region.ports[source.output]
    if (port === undefined) return undefined
    try {
      return typeExprFromDinksterWire(port)
    } catch {
      return undefined
    }
  }
  if (output.mode !== undefined && output.mode !== 'gather' && output.mode !== 'compact' && output.mode !== 'flatten' && output.mode !== 'last') return undefined
  const inner = bodyOutputType(producer.region, output.source, joinPath(path, source.node), context)
  if (inner === undefined) return undefined
  return output.mode === 'flatten' || output.mode === 'last' ? inner : { kind: 'list', element: inner }
}

/**
 * Per-scope cycle detection over $link edges (consumer -> producer).
 * '$region' reads and links to missing nodes contribute no edge; scopes are
 * independent (a body cannot link out, so no cross-scope cycles exist).
 */
function detectCycle(
  graph: DinksterGraphWire,
  prefix: string,
  present: ReadonlySet<string>,
  context: DinksterGraphValidationContext | undefined,
  out: Diagnostic[],
): void {
  const edges = new Map<string, string[]>()
  for (const [id, entry] of Object.entries(graph.nodes)) {
    const inputs = isDinksterRegionEntry(entry) ? entry.region.inputs : entry.inputs
    const producers: string[] = []
    for (const value of Object.values(inputs)) {
      const link = asDinksterLink(value)
      if (link !== undefined && link.node !== DINKSTER_REGION_PSEUDO_NODE && present.has(link.node))
        producers.push(link.node)
    }
    edges.set(id, producers)
  }

  // Iterative three-color DFS; report each cycle once, at its discovery node.
  const state = new Map<string, 'visiting' | 'done'>()
  for (const start of edges.keys()) {
    if (state.has(start)) continue
    const stack: { id: string; next: number }[] = [{ id: start, next: 0 }]
    state.set(start, 'visiting')
    while (stack.length > 0) {
      const frame = stack[stack.length - 1]!
      const producers = edges.get(frame.id) ?? []
      if (frame.next >= producers.length) {
        state.set(frame.id, 'done')
        stack.pop()
        continue
      }
      const producer = producers[frame.next]!
      frame.next += 1
      const s = state.get(producer)
      if (s === 'done') continue
      if (s === 'visiting') {
        const from = stack.findIndex((f) => f.id === producer)
        const members = stack.slice(from).map((f) => joinPath(prefix, f.id))
        const titles = members.map((member) => context?.get(member)?.title ?? member)
        const parts = messageParts('link cycle: ', ...[...titles, titles[0]!].flatMap((title, index) => [...(index === 0 ? [] : [' -> ']), messageName('node', title)]))
        const anchored = anchorData(context, joinPath(prefix, producer))
        out.push(
          diag('error', 'compile', 'dinksterGraph.cycle', messagePlainText(parts), { ...anchored, messageParts: parts, data: { ...anchored.data, cycle: titles } }),
        )
        continue
      }
      state.set(producer, 'visiting')
      stack.push({ id: producer, next: 0 })
    }
  }
}
