import { createTransactionBuilder, type CommandInvocation } from '../commands/contract.js'
import { JOIN_COMMANDS, outputJoinSourceGuard, type JoinRelay, type OutputJoinPlan } from '../commands/join-commands.js'
import { occurrenceEndpointReferencesDefinition } from '../compile/effective-topology.js'
import { documentResolver } from '../compile/compile.js'
import { canonicalJson, fnv1a64 } from '../compile/hash.js'
import { diag, type Diagnostic } from '../diagnostics.js'
import { boundaryItems, type Json, type WorkflowDocument } from '../format/document.js'
import { ownJson } from '../format/json.js'
import { isPortEndpoint, isRerouteRef, isWidgetTapRef, type LinkEndpoint, type PortRef, type WidgetTapRef } from '../ids.js'
import { primitiveForField, primitiveOf } from '../primitive.js'
import { buildGraphConnectivity, elabInputsOf, elaborateInterface } from '../schema/elaborate.js'
import type { SchemaResolver } from '../schema/derive-boundary.js'
import type { NodeSchema } from '../schema/model.js'
import { netSinkKey, solveGraphTypes } from '../schema/solve.js'
import { readWhenUnset } from '../schema/widget-defaults.js'
import type { ReplacementJoin } from './import-model.js'
import { resolveReplacementJoins } from './join.js'

export interface OutputJoinPlanResult {
  readonly plan?: OutputJoinPlan
  readonly diagnostics: readonly Diagnostic[]
  /** Source node remains, so an ordinary replacement can follow in one batch. */
  readonly document?: WorkflowDocument
}

/** Plan all joined outputs against one unchanged source, then type-check their new consumers. */
export function planReplacementJoins(
  document: WorkflowDocument,
  graphId: string,
  nodeId: string,
  sourceSchema: NodeSchema,
  joins: readonly ReplacementJoin[],
  schemas: Iterable<NodeSchema>,
  resolve: SchemaResolver,
  retainedOutputs: ReadonlySet<string> = new Set(),
  actor?: string,
): OutputJoinPlanResult {
  const fail = (code: string, message: string): OutputJoinPlanResult => ({
    diagnostics: [diag('error', 'import', `import.join.${code}`, message)],
  })
  const graph = document.graphs[graphId]
  const node = graph?.nodes[nodeId]
  if (graph === undefined || node === undefined) return fail('source', 'The node is no longer here. Import it again.')
  if (node.mode !== undefined && node.mode !== 'active')
    return fail('mode', 'Turn this node on before joining its wires.')
  for (const topology of Object.values(document.occurrenceTopologies ?? {})) {
    if (
      Object.values(topology.links).some((link) =>
        [link.from, link.to].some((endpoint) =>
          endpoint.kind === 'boundary'
            ? occurrenceEndpointReferencesDefinition(endpoint, graphId, nodeId)
            : topology.bodyGraph === graphId && !isRerouteRef(endpoint.endpoint) && endpoint.endpoint.node === nodeId,
        ),
      )
    )
      return fail(
        'localWires',
        'One use of this subgraph has its own wires on this node. Unplug those wires first.',
      )
  }
  const available = [...schemas]
  const resolved = resolveReplacementJoins(graph, nodeId, sourceSchema, joins, available, retainedOutputs)
  if (!resolved.ok) return { diagnostics: resolved.diagnostics }
  const fields = new Map(
    elabInputsOf(elaborateInterface(sourceSchema, node, buildGraphConnectivity(graph)(node.id))).map((input) => [
      input.address.port as string,
      input,
    ]),
  )
  const relays: Record<string, JoinRelay> = {}
  for (const join of resolved.joins) {
    const exposed = boundaryItems(graph.boundary, 'inputs').some((item) =>
      [item.binds, ...(item.alsoBinds ?? [])].some(
        (binding) => binding.kind === 'port' && binding.node === nodeId && binding.port === join.input,
      ),
    )
    if (join.source.kind === 'endpoint' && isPortEndpoint(join.source.endpoint) && !exposed) continue
    if (relays[join.input] !== undefined) continue
    const input = fields.get(join.input)!
    const name = input.spec.displayName ?? join.input
    const primitive = primitiveForField(available, input.spec)
    const shape = primitive === undefined ? undefined : primitiveOf(primitive)
    if (primitive === undefined || shape === undefined)
      return fail('literal', `Its ${name} input value cannot be kept on a wire. Connect a value node before joining its wires.`)
    const fallback = Object.hasOwn(node.values, join.input)
      ? node.values[join.input]
      : (input.derivedValue ?? readWhenUnset(input.spec))
    const owned = fallback === undefined ? undefined : ownJson(fallback)
    if (owned !== undefined && !owned.ok)
      return fail('value', `Its ${name} input value cannot be kept on a wire. Give it a valid value first.`)
    const controller = join.source.kind === 'endpoint' ? undefined : node.controllers?.[join.input]
    relays[join.input] = {
      type: primitive.type,
      input: shape.value.id,
      output: shape.output.id,
      values: owned?.ok ? { [shape.value.id]: owned.value } : {},
      ...(controller === undefined ? {} : { controller }),
    }
  }
  const types = new Set([
    ...Object.values(document.graphs).flatMap((graph) => Object.values(graph.nodes).map((node) => node.type)),
    ...Object.values(relays).map((relay) => relay.type),
  ])
  const plan: OutputJoinPlan = {
    graphId,
    nodeId,
    sourceGuard: outputJoinSourceGuard(document, graphId),
    acceptanceGuard: fnv1a64(canonicalJson(resolve.typeAcceptance?.() ?? null)),
    schemaGuards: [...types]
      .filter((type) => !type.startsWith('#'))
      .map((type) => ({
        type,
        hash: fnv1a64(canonicalJson(resolve(type) ?? null)),
      })),
    joins: resolved.joins,
    relays,
  }
  const tx = createTransactionBuilder(document, actor)
  const diagnostics = JOIN_COMMANDS[0]!.run(document, { plan } as unknown as Json, tx, { kind: 'shared-replay' })
  if (diagnostics.some((diagnostic) => diagnostic.severity === 'error')) return { diagnostics }
  const localResolve: SchemaResolver = Object.assign(
    (type: string) => (type === sourceSchema.type ? sourceSchema : resolve(type)),
    { typeAcceptance: () => resolve.typeAcceptance?.(), typeDisplayNames: resolve.typeDisplayNames },
  )
  const nextResolve = documentResolver(tx.current, localResolve)
  const changedGraphs = new Set([graphId])
  let added = true
  while (added) {
    added = false
    for (const graph of Object.values(tx.current.graphs)) {
      if (
        !changedGraphs.has(graph.id) &&
        Object.values(graph.nodes).some((node) => node.type.startsWith('#') && changedGraphs.has(node.type.slice(1)))
      ) {
        changedGraphs.add(graph.id)
        added = true
      }
    }
  }
  for (const id of changedGraphs) {
    const next = tx.current.graphs[id]!
    const solved = solveGraphTypes(next, nextResolve)
    const incompatibleInput = (endpoint: PortRef | WidgetTapRef): OutputJoinPlanResult => {
      const consumer = next.nodes[endpoint.node]!
      const schema = nextResolve(consumer.type)
      const port = isWidgetTapRef(endpoint) ? endpoint.tap : endpoint.port
      const input = schema === undefined ? undefined : elabInputsOf(elaborateInterface(schema, consumer,
        buildGraphConnectivity(next)(consumer.id))).find((input) => input.address.port === port)
      return fail('type', `The ${input?.spec.displayName ?? port} input on ${consumer.title ?? schema?.displayName ?? 'the connected node'} cannot accept the joined value. Unplug that wire first.`)
    }
    const changedOccurrence = (endpoint: LinkEndpoint): boolean => {
      if (isRerouteRef(endpoint)) return false
      const type = next.nodes[endpoint.node]?.type
      return type !== undefined && type.startsWith('#') && changedGraphs.has(type.slice(1))
    }
    const affected = new Set(id === graphId ? resolved.joins.flatMap((join) => join.links) : [])
    for (const link of Object.values(next.links)) {
      if (
        document.graphs[id]?.links[link.id] === undefined ||
        changedOccurrence(link.from) ||
        changedOccurrence(link.to)
      )
        affected.add(link.id)
    }
    // A changed structural segment also changes every leaf below its junction.
    const pending = [...affected].flatMap((id) => {
      const to = next.links[id]?.to
      return to !== undefined && isRerouteRef(to) ? [to.reroute as string] : []
    })
    const visited = new Set<string>()
    while (pending.length > 0) {
      const reroute = pending.pop()!
      if (visited.has(reroute)) continue
      visited.add(reroute)
      for (const link of Object.values(next.links)) {
        if (!isRerouteRef(link.from) || link.from.reroute !== reroute) continue
        affected.add(link.id)
        if (isRerouteRef(link.to)) pending.push(link.to.reroute)
      }
    }
    for (const id of affected) {
      const link = next.links[id]!
      if (!isRerouteRef(link.to) && solved.linkVerdicts.get(link.id) !== 'ok')
        return incompatibleInput(link.to)
    }
    const nets = new Set(id === graphId ? resolved.joins.flatMap((join) => join.nets) : [])
    for (const net of Object.values(next.nets))
      if (changedOccurrence(net.source) || net.sinks.some(changedOccurrence)) nets.add(net.id)
    for (const netId of nets) {
      const net = next.nets[netId]!
      const sink = net.sinks.find((_, index) => solved.netSinkVerdicts.get(netSinkKey(netId, index)) !== 'ok')
      if (sink !== undefined) return incompatibleInput(sink)
    }
  }
  return { plan, diagnostics, document: tx.current }
}

export const outputJoinInvocation = (plan: OutputJoinPlan, actor?: string): CommandInvocation => ({
  command: 'node.joinOutputs',
  params: { plan } as unknown as Json,
  ...(actor === undefined ? {} : { actor }),
})

/** Removal is deliberately separate so ordinary replacements can use the same joins. */
export function joinedNodeRemovalInvocation(
  document: WorkflowDocument,
  plan: OutputJoinPlan,
  actor?: string,
): CommandInvocation | undefined {
  const graph = document.graphs[plan.graphId]
  if (graph === undefined) return undefined
  const old = (endpoint: LinkEndpoint): boolean => !isRerouteRef(endpoint) && endpoint.node === plan.nodeId
  const joinedOutputs = new Set(plan.joins.map((join) => join.output))
  if (
    Object.values(graph.links).some(
      (link) => isPortEndpoint(link.from) && old(link.from) && !joinedOutputs.has(link.from.port),
    ) ||
    Object.values(graph.nets).some(
      (net) => old(net.source) && net.sinks.length > 0 && !joinedOutputs.has(net.source.port),
    ) ||
    boundaryItems(graph.boundary, 'outputs').some(
      (item) => item.binds.kind === 'port' && item.binds.node === plan.nodeId && !joinedOutputs.has(item.binds.port),
    )
  )
    return undefined
  if (
    Object.values(graph.links).some((link) => isWidgetTapRef(link.from) && old(link.from)) ||
    boundaryItems(graph.boundary, 'outputs').some(
      (item) => item.binds.kind === 'widgetTap' && item.binds.node === plan.nodeId,
    )
  )
    return undefined
  const joinedInputs = new Set(plan.joins.map((join) => join.input))
  if (
    boundaryItems(graph.boundary, 'inputs').some((item) =>
      [item.binds, ...(item.alsoBinds ?? [])].some(
        (binding) =>
          binding.kind !== 'unbound' &&
          binding.node === plan.nodeId &&
          (binding.kind !== 'port' || !joinedInputs.has(binding.port)),
      ),
    )
  )
    return undefined
  return {
    command: 'batch',
    params: {
      invocations: [
        outputJoinInvocation(plan),
        { command: 'node.remove', params: { graphId: plan.graphId, nodeIds: [plan.nodeId] } },
      ],
    } as unknown as Json,
    ...(actor === undefined ? {} : { actor }),
  }
}
