import { effectiveOccurrenceTopology, type EffectiveLinkIdentity } from '../compile/effective-topology.js'
import { estimatedListCountValues, type OccurrenceSolveOptions } from '../compile/occurrence-solve.js'
import { occurrenceDynamicView } from '../compile/occurrence-view.js'
import { diag, type Diagnostic } from '../diagnostics.js'
import type { GraphDef, Json, OccurrenceLinkEndpoint, WorkflowDocument } from '../format/document.js'
import { asLinkId, asNodeId, isPortEndpoint, type OccurrenceRef } from '../ids.js'
import { graphAtInstancePath } from '../invariants.js'
import { buildRerouteIndex, traceEndpointAll } from '../reroute.js'
import type { SchemaResolver } from '../schema/derive-boundary.js'
import { buildGraphConnectivity, elaborateInterface, elabOutputsOf } from '../schema/elaborate.js'
import { createTransactionBuilder, executeCommand, type CommandInvocation } from './contract.js'
import { coreCommandRegistry } from './core-commands.js'
import { planOccurrenceLinkCommand } from './occurrence-link-commands.js'

export type OccurrenceLinkIntention =
  | {
      readonly kind: 'connect'
      readonly owner: OccurrenceRef
      readonly bodyGraph: string
      readonly from: OccurrenceLinkEndpoint
      readonly to: OccurrenceLinkEndpoint
    }
  | {
      readonly kind: 'disconnect' | 'restore'
      readonly owner: OccurrenceRef
      readonly bodyGraph: string
      readonly link: EffectiveLinkIdentity
    }
  | {
      readonly kind: 'rewire'
      readonly owner: OccurrenceRef
      readonly bodyGraph: string
      readonly link: EffectiveLinkIdentity
      readonly to: OccurrenceLinkEndpoint
    }
  | {
      readonly kind: 'rewireSource'
      readonly owner: OccurrenceRef
      readonly bodyGraph: string
      readonly links: readonly EffectiveLinkIdentity[]
      readonly from: OccurrenceLinkEndpoint
    }

export type OccurrenceLinkPlanResult =
  | { readonly ok: true; readonly invocation: CommandInvocation }
  | { readonly ok: false; readonly diagnostics: readonly Diagnostic[] }

/** Resolve one occurrence-local gesture into an opaque dispatch invocation. */
export function planOccurrenceLinkMutation(
  document: WorkflowDocument,
  resolver: SchemaResolver,
  intention: OccurrenceLinkIntention,
): OccurrenceLinkPlanResult {
  try {
    const planned = planOccurrenceLinkCommand(document, resolver, {
      command: `occurrence.link.${intention.kind}`,
      owner: intention.owner,
      bodyGraph: intention.bodyGraph,
      ...('from' in intention ? { from: intention.from } : {}),
      ...('to' in intention ? { to: intention.to } : {}),
      ...('link' in intention ? { link: intention.link } : {}),
      ...('links' in intention ? { links: intention.links } : {}),
    })
    return planned === undefined
      ? {
          ok: false,
          diagnostics: [diag(
            'error',
            'command',
            'occurrence.link.planUnavailable',
            `occurrence.link.${intention.kind}: endpoint, delivery, or owner topology cannot be resolved`,
          )],
        }
      : { ok: true, invocation: planned.invocation }
  } catch {
    return {
      ok: false,
      diagnostics: [diag(
        'error',
        'command',
        'occurrence.link.planUnavailable',
        `occurrence.link.${intention.kind}: trusted plan could not be constructed`,
      )],
    }
  }
}

/** Clear currently absent outputs in one edit, without changing counts or sibling deliveries. */
export function planClearUnusedSlots(
  document: WorkflowDocument, resolve: SchemaResolver, graphId: string,
  nodeIds: readonly string[], instancePath: readonly string[] | undefined,
  options: OccurrenceSolveOptions = {},
): { readonly ok: true; readonly invocation?: CommandInvocation }
  | { readonly ok: false; readonly diagnostics: readonly Diagnostic[] } {
  const graph = document.graphs[graphId]
  if (graph === undefined || instancePath !== undefined && graphAtInstancePath(document, instancePath)?.id !== graphId)
    return { ok: false, diagnostics: [diag('error', 'command', 'dynamic.compact.ownerMissing', 'The graph occurrence is no longer available.')] }
  const path = instancePath?.map(asNodeId)
  const owner = path?.length ? { instancePath: path.slice(0, -1), node: path[path.length - 1]! } : undefined
  const effective = owner === undefined ? undefined : effectiveOccurrenceTopology(document, resolve, owner)
  if (effective?.diagnostics.some((d) => d.severity === 'error')) return { ok: false, diagnostics: effective.diagnostics }
  const view = occurrenceDynamicView(document, resolve, path ?? [], path?.length ? document.root : graphId)
  const counts = path === undefined ? new Map<string, Readonly<Record<string, number>>>()
    : estimatedListCountValues(document, resolve, graphId, path, options)
  const deliveries = effective === undefined ? [] : [...effective.links, ...effective.projectedParentLinks]
  const local = deliveries.filter((link) => link.from.graphId === graphId && link.to.graphId === graphId)
  const projected: GraphDef = effective === undefined ? graph : {
    ...graph, nets: {}, links: Object.fromEntries(local.map((link, index) => {
      const id = asLinkId(`clear${index}`)
      return [id, { id, from: link.from.endpoint, to: link.to.endpoint }]
    })),
  }
  const connected = buildGraphConnectivity(projected)
  const retained = new Map<string, Set<string>>()
  for (const nodeId of new Set(nodeIds)) {
    const stored = graph.nodes[nodeId]
    const schema = stored && resolve(stored.type)
    if (!stored || !schema) continue
    const dynamic = view.dynamic.get(nodeId)
    const node = { ...stored, values: view.values.get(nodeId) ?? stored.values,
      ...(dynamic === undefined ? {} : { dynamic }) }
    const base = connected(node.id)
    const outputs: string[] = deliveries.filter((link) => link.from.graphId === graphId &&
      isPortEndpoint(link.from.endpoint) && link.from.endpoint.node === nodeId)
      .flatMap((link) => isPortEndpoint(link.from.endpoint) ? [link.from.endpoint.port] : [])
    const elaborated = elaborateInterface(schema, node, { ...base,
      isOutputConnected: (port, kind) => base.isOutputConnected(port, kind) || (kind !== 'tap' && outputs.includes(port)),
      outputPorts: () => [...new Set([...(base.outputPorts?.() ?? []), ...outputs])],
    }, { ...(counts.has(nodeId) ? { listCountValues: counts.get(nodeId)! } : {}),
      ...(options.fileFacts === undefined ? {} : { fileFacts: options.fileFacts }) })
    retained.set(nodeId, new Set([...elabOutputsOf(elaborated)].filter((output) => output.kept !== undefined)
      .map((output) => output.address.port)))
  }
  const reroutes = buildRerouteIndex(projected)
  const dead = (from: Parameters<typeof traceEndpointAll>[1]): boolean => {
    const sources = traceEndpointAll(projected, from, reroutes)
    return sources.length > 0 && sources.every((source) => source.kind === 'output' &&
      retained.get(source.ref.node)?.has(source.ref.port) === true)
  }
  const tx = createTransactionBuilder(document)
  const registry = coreCommandRegistry([], resolve)
  const invocations: CommandInvocation[] = []
  const append = (invocation: CommandInvocation): readonly Diagnostic[] => {
    const diagnostics = executeCommand(registry.get(invocation.command)!, tx.current, invocation.params, tx,
      { kind: 'initial', schemaResolverFor: () => resolve })
    if (!diagnostics.some((d) => d.severity === 'error')) invocations.push(invocation)
    return diagnostics
  }
  if (owner === undefined) {
    for (const link of Object.values(graph.links)) if (dead(link.from)) {
      const diagnostics = append({ command: 'link.disconnect', params: { graphId, linkId: link.id } })
      if (diagnostics.some((d) => d.severity === 'error')) return { ok: false, diagnostics }
    }
    for (const net of Object.values(graph.nets)) if (dead(net.source)) {
      const diagnostics = append({ command: 'net.remove', params: { graphId, netId: net.id } })
      if (diagnostics.some((d) => d.severity === 'error')) return { ok: false, diagnostics }
    }
  } else {
    for (const link of deliveries) {
      if (link.from.graphId !== graphId || !dead(link.from.endpoint)) continue
      const planned = planOccurrenceLinkMutation(tx.current, resolve, { kind: 'disconnect', owner, bodyGraph: graphId, link: link.identity })
      if (!planned.ok) return planned
      const diagnostics = append(planned.invocation)
      if (diagnostics.some((d) => d.severity === 'error')) return { ok: false, diagnostics }
    }
  }
  // Count-grown outputs store no members; ordinary dynamic input cleanup keeps its existing command.
  for (const nodeId of new Set(nodeIds)) if (graph.nodes[nodeId]?.dynamic !== undefined) {
    const diagnostics = append({ command: 'dynamic.compact', params: { graphId, nodeId } })
    if (diagnostics.some((d) => d.severity === 'error')) return { ok: false, diagnostics }
  }
  return { ok: true, ...(invocations.length === 0 ? {} : { invocation: invocations.length === 1 ? invocations[0]!
    : { command: 'batch', params: { invocations } as unknown as Json } }) }
}
