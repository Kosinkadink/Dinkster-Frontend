import {
  buildGraphConnectivity, buildRerouteIndex, changedAroundUses, changedWorkflowParts, deriveMirrorEstimates, documentPrimitiveResolver,
  effectiveWidgetDefault, elabInputsOf, elabOutputsOf, elaborateInterface, hasPreviewSurface, occurrenceWalker, outputsOf, primitiveOf,
  isPortEndpoint, oncePerGraph, reachable, traceEndpoint, valueKeyOf, withPrimitiveValue,
  type CompanionSourceMap, type ElaborateOptions, type GraphDef, type Json, type MirrorEstimateMap, type NodeId,
  type NodeSchema, type OccurrencePlace, type WorkflowDocument,
} from '@dinkster/core'
import { sameExcept, sameExecutionDocument, type ViewRead } from './workflow-view-worker.js'
import { videoInputFacts } from './video-frames.js'
import { mediaBeforeRun, type MediaBeforeRun } from './media-before-run.js'
import { anyKindPreviewInput } from './value-preview.js'

export interface DisplayCompanionInput {
  readonly document: WorkflowDocument
  /** The graph shown, which may hold unstored editor drafts. */
  readonly def: GraphDef | undefined
  /** Undefined when the shown occurrence is not known: the graph is read as itself. */
  readonly instancePath: readonly string[] | undefined
  readonly schemas: ReadonlyMap<string, NodeSchema>
  readonly authoritativeSchemas?: boolean
  /** Undefined for in-place frames, whose sources do not use outer scene rows. */
  readonly automaticValues: ReadonlyMap<string, ReadonlyMap<string, Json>> | undefined
  readonly mirrorPreviews?: boolean
  readonly hasExecution?: boolean
}

export interface DisplayCompanionResult {
  readonly sources: CompanionSourceMap
  readonly estimates?: MirrorEstimateMap
  readonly media?: ReadonlyMap<string, { readonly outputs: ReadonlyMap<string, MediaBeforeRun>; readonly input?: MediaBeforeRun }>
}

export interface DisplayCompanionSnapshot extends DisplayCompanionResult {
  readonly pending: boolean | ((nodeId: string, inputId?: string) => boolean)
}

const draftWiring = oncePerGraph((def) => {
  const index = buildRerouteIndex(def)
  const drivers = new Map<string, Map<string, string>>()
  const forward = new Map<string, Set<string>>()
  const connect = (from: string, to: string, input: string) => {
    let targets = forward.get(from)
    if (!targets) forward.set(from, targets = new Set())
    targets.add(to)
    let inputs = drivers.get(to)
    if (!inputs) drivers.set(to, inputs = new Map())
    inputs.set(input, from)
  }
  for (const { from, to } of Object.values(def.links)) {
    if (!isPortEndpoint(to)) continue
    const trace = traceEndpoint(def, from, index)
    if (trace.kind === 'output') connect(trace.ref.node, to.node, to.port)
    if (trace.kind === 'tapValue') connect(trace.node, to.node, to.port)
  }
  for (const net of Object.values(def.nets)) {
    for (const sink of net.sinks) connect(net.source.node, sink.node, sink.port)
  }
  return { drivers, forward }
}, (wiring) => wiring)

/** A result depends on the whole node, but each arriving value depends only on its driver. */
export function draftImpact(def: GraphDef, changed: ReadonlySet<string>) {
  const { drivers, forward } = draftWiring(def)
  const affected = reachable(changed, forward)
  const result = (id: string) => affected.has(id)
  // Editing a node can invalidate its result without loading any of its inputs.
  const incoming = (nodeId: string, inputId?: string) => {
    if (!affected.has(nodeId)) return false
    const inputs = drivers.get(nodeId)
    if (inputs === undefined) return false
    if (inputId === undefined) return [...inputs.values()].some(result)
    const source = inputs.get(inputId)
    return source !== undefined && affected.has(source)
  }
  return { result, incoming }
}

function valueEditImpact(before: GraphDef, after: GraphDef) {
  // A worker can still be on the previous value when an isolated node is
  // added or removed. Unchanged wiring keeps those nodes independent.
  if (before.links !== after.links || before.nets !== after.nets || before.reroutes !== after.reroutes ||
      before.boundary !== after.boundary || before.ext !== after.ext || before.executionTarget !== after.executionTarget) return
  const changed = new Set<string>()
  for (const [id, node] of Object.entries(after.nodes)) {
    const old = before.nodes[id]
    if (old === node) continue
    if (old && !sameExcept(old, node, 'values')) return
    changed.add(id)
  }
  return draftImpact(after, changed)
}

/** A root edit reaches an inline preview through its own use, not every copy of the definition. */
export function pendingPreviewChanges(before: WorkflowDocument, after: WorkflowDocument):
  (graphId: string, nodeId: string, path: readonly string[] | undefined, inputId?: string) => boolean {
  if (!sameExecutionDocument({ ...before, graphs: after.graphs }, after)) return () => true
  if (Object.keys(before.graphs).every(id => id === after.root || before.graphs[id] === after.graphs[id])) {
    const prior = before.graphs[before.root], root = after.graphs[after.root]
    const impact = prior && root && valueEditImpact(prior, root)
    if (impact) return (graphId, nodeId, path, inputId) => path?.length
      ? impact.result(path[0]!) : graphId === after.root && (!prior?.nodes[nodeId] || impact.incoming(nodeId, inputId))
    const changes = changedAroundUses(before.graphs, after.graphs)
    return (graphId: string, nodeId: string, path: readonly string[] | undefined) =>
      changes.groupChanged(path?.length ? after.root : graphId, path?.[0] ?? nodeId)
  }
  return changedWorkflowParts(before.graphs, after.graphs).has
}

/** Compare with the last completed evaluation, including a draft since retracted or superseded. */
export function pendingCompanions(previous: DisplayCompanionInput | undefined, current: DisplayCompanionInput): DisplayCompanionSnapshot['pending'] {
  if (!previous ||
      previous.mirrorPreviews !== current.mirrorPreviews || previous.hasExecution !== current.hasExecution ||
      JSON.stringify(previous.instancePath) !== JSON.stringify(current.instancePath)) return true
  const before = previous.def
  const def = current.def
  const edited = !sameExecutionDocument(previous.document, current.document)
  if (!edited && before === def) return false
  if (!before || !def || before.id !== def.id) return true
  const stored = current.document.graphs[def.id]
  if (edited && (!stored || !previous.document.graphs[before.id])) return true
  if (!edited && (before.links !== def.links || before.nets !== def.nets ||
      before.reroutes !== def.reroutes || Object.keys(before.nodes).length !== Object.keys(def.nodes).length)) return true
  const parts = edited && pendingPreviewChanges(previous.document, current.document)
  const changed = new Set<string>()
  for (const [id, node] of Object.entries(def.nodes)) {
    const old = before.nodes[id]
    if (!old || old.values !== node.values && JSON.stringify(old.values) !== JSON.stringify(node.values)) changed.add(id)
  }
  const draft = changed.size > 0 && draftImpact(stored ?? def, changed).incoming
  return parts ? (id, input) => parts(def.id, id, current.instancePath, input) || (draft && draft(id, input)) : draft
}

export function displayCompanionSources(input: DisplayCompanionInput, read?: (query: ViewRead) => unknown): DisplayCompanionResult {
  const { def, instancePath, automaticValues } = input
  if (def === undefined) return { sources: new Map() }
  // Unstored editor drafts are part of the graph read here.
  const document = input.document.graphs[def.id] === def ? input.document
    : { ...input.document, graphs: { ...input.document.graphs, [def.id]: def } }
  const resolveSchema = (type: string) => input.schemas.get(type)
  const place: OccurrencePlace = { graphId: def.id, instancePath: instancePath ?? [] }
  const walker = occurrenceWalker(document, resolveSchema)
  const tapDefaults = new Map<string, ReadonlyMap<string, Json | undefined>>()
  let connectivity: ReturnType<typeof buildGraphConnectivity> | undefined
  let resolvePrimitive: ReturnType<typeof documentPrimitiveResolver> | undefined
  // Dynamic members and primitive fields use the same defaults their own
  // widget draws, including the automatic value selected for this occurrence.
  const tapValueOf = (at: OccurrencePlace, nodeId: string, inputId: string) => {
    if (at.graphId !== place.graphId || JSON.stringify(at.instancePath) !== JSON.stringify(place.instancePath)) return undefined
    let defaults = tapDefaults.get(nodeId)
    if (defaults === undefined) {
      const resolved = new Map<string, Json | undefined>()
      const node = def.nodes[nodeId]
      let schema = node === undefined ? undefined : resolveSchema(node.type)
      const shape = schema && primitiveOf(schema)
      if (schema !== undefined && shape !== undefined && node !== undefined) {
        resolvePrimitive ??= documentPrimitiveResolver(document, resolveSchema)
        const effective = resolvePrimitive(def.id, node, instancePath as readonly NodeId[] | undefined)
        if (effective !== undefined) schema = withPrimitiveValue(schema, shape, effective)
      }
      if (node !== undefined && schema !== undefined) {
        const items = elabInputsOf(elaborateInterface(schema, node,
          (connectivity ??= buildGraphConnectivity(def))(node.id), { promoteGhosts: false }))
        for (const item of items) {
          if (item.spec.widget === undefined) continue
          const key = valueKeyOf(item)
          const automatic = automaticValues?.get(nodeId)
          resolved.set(key, automatic?.has(key) ? automatic.get(key) : effectiveWidgetDefault(item.spec.widget))
        }
      }
      defaults = resolved
      tapDefaults.set(nodeId, defaults)
    }
    return defaults.get(inputId)
  }
  const sources = walker.sourcesOf(place, automaticValues === undefined ? undefined : tapValueOf)
  const fileFacts: ElaborateOptions['fileFacts'] = read === undefined ? undefined : (digest) =>
    read({ key: JSON.stringify(['file', [digest]]), method: 'file', args: [digest] }) as ReturnType<NonNullable<ElaborateOptions['fileFacts']>>
  const estimates = input.mirrorPreviews === true
    ? deriveMirrorEstimates(document, resolveSchema, place, {
        ...(fileFacts === undefined ? {} : {
          fileFacts,
          inputFacts: (at, nodeId, inputId) => videoInputFacts(walker, fileFacts, { ...at, nodeId, inputId }),
        }),
        ...(input.hasExecution && read !== undefined ? {
          producerValue: (nodeId, outputId, path) => read({
            key: JSON.stringify(['producer', nodeId, outputId, path ?? null]),
            method: 'producer',
            args: [nodeId, outputId, path],
          }) as Json | undefined,
        } : {}),
      })
    : undefined
  const media = new Map<string, { outputs: Map<string, MediaBeforeRun>; input?: MediaBeforeRun }>()
  // Every node with a preview, a subgraph node included, shows the media it will hold in this use.
  if (input.mirrorPreviews === true) for (const id of Object.keys(def.nodes)) {
    const held = walker.nodeOf({ ...place, nodeId: id })
    if (held === undefined) continue
    const { node, schema } = held
    // A loader can represent a wired image without declaring a final preview.
    const wired = sources.get(id)
    if (!hasPreviewSurface(schema) && !(wired && outputsOf(schema).some(output =>
      output.represents && wired.has(output.represents.input)))) continue
    const outputs = new Map<string, MediaBeforeRun>()
    for (const output of elabOutputsOf(elaborateInterface(schema, node))) {
      if (output.spec.preview !== true && !(output.spec.represents && wired?.has(output.spec.represents.input))) continue
      const value = mediaBeforeRun(walker, { ...place, nodeId: node.id, outputId: output.address.port })
      if (value !== undefined) outputs.set(output.address.port, value)
    }
    const inputId = anyKindPreviewInput(schema)
    const value = inputId === undefined ? undefined : mediaBeforeRun(walker, { ...place, nodeId: node.id, inputId })
    media.set(node.id, { outputs, ...(value === undefined ? {} : { input: value }) })
  }
  return { sources, ...(estimates === undefined ? {} : { estimates }), media }
}
