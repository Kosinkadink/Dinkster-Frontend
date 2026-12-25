import {
  asNodeId, boundaryItems, buildGraphConnectivity, defaultValuesOf, documentNodeResolver, elaborateInterface, elabInputsOf,
  EMPTY_CONNECTIVITY, effectiveOccurrenceTopology, initialDynamicStateOf, isPortEndpoint, isWidgetTapRef, solveOccurrenceTypes,
  type CommandInvocation, type Diagnostic, type Json, type LinkEndpoint, type SchemaResolver, type WorkflowDocument,
} from '@dinkster/core'
import { resolveNodeOccurrence } from './problem-display.js'

export type ListInputRepair = 'repeat-items' | 'use-one-item' | 'put-in-list'

/** The node a repair inserts, found by the host role it serves, and the rows the repair wires. */
function repairNode(resolve: SchemaResolver, action: Exclude<ListInputRepair, 'repeat-items'>) {
  const one = action === 'use-one-item'
  const schema = resolve.forHostRole?.(one ? 'get-item' : 'make-list')
  const parts = schema?.hostRole?.parts
  const input = parts?.[one ? 'list' : 'items']
  const output = parts?.[one ? 'item' : 'list']
  return schema === undefined || input === undefined || output === undefined
    ? undefined : { schema, input, output, index: one ? parts?.['index'] : undefined }
}

export function listInputDirection(diagnostic: Diagnostic): 'list' | 'single' | undefined {
  return diagnostic.code === 'solve.listIntoScalar' || diagnostic.code === 'validation.list-into-scalar' ? 'list'
    : diagnostic.code === 'solve.scalarIntoList' || diagnostic.code === 'validation.scalar-into-list' ? 'single' : undefined
}

/** Re-read the current delivery, not the English text or a previous scene's wire id. */
export function listInputTarget(document: WorkflowDocument, diagnostic: Diagnostic, resolve: SchemaResolver) {
  if (listInputDirection(diagnostic) === undefined) return undefined
  const ref = diagnostic.refs?.find((ref) => ref.direction === 'input')
  const nodeId = diagnostic.anchor?.occurrence?.node ?? diagnostic.anchor?.port?.node ?? ref?.nodeId
  const port = diagnostic.anchor?.port?.port ?? ref?.portId
  const location = diagnostic.anchor?.occurrence === undefined ? undefined : resolveNodeOccurrence(document, diagnostic.anchor.occurrence)
  if (diagnostic.anchor?.occurrence !== undefined && location === undefined) return undefined
  const graphId = location?.graphId ?? ref?.graphId ?? document.root
  const graph = document.graphs[graphId]
  const node = nodeId === undefined ? undefined : graph?.nodes[nodeId]
  if (graph === undefined || node === undefined || port === undefined) return undefined
  const matches = (to: LinkEndpoint): boolean => isPortEndpoint(to) && to.node === node.id && to.port === port
  const instancePath = diagnostic.anchor?.occurrence?.instancePath ?? []
  const topology = instancePath.length === 0 ? undefined : effectiveOccurrenceTopology(document, resolve,
    { instancePath: instancePath.slice(0, -1), node: instancePath.at(-1)! })
  const delivery = topology === undefined ? undefined : [...topology.links, ...topology.projectedParentLinks]
    .find((link) => link.to.graphId === graphId && matches(link.to.endpoint)
      && link.to.instancePath.join('/') === instancePath.join('/'))
  const link = topology === undefined ? Object.values(graph.links).find((link) => matches(link.to))
    : delivery?.identity.kind === 'definition' ? graph.links[delivery.identity.linkId] : undefined
  const net = topology === undefined ? Object.values(graph.nets).find((net) => net.sinks.some(matches))
    : delivery?.identity.kind === 'definitionNetSink' ? graph.nets[delivery.identity.netId] : undefined
  const from = delivery?.from.endpoint ?? link?.from ?? net?.source
  const boundary = delivery?.identity.kind === 'parentLeg' ? boundaryItems(graph.boundary, 'inputs')
    .find((item) => [item.binds, ...(item.alsoBinds ?? [])].some((binding) =>
      binding.kind === 'port' && binding.node === node.id && binding.port === port)) : undefined
  return { graph, node, port, from, link, net, delivery, boundary, instancePath }
}

export function listInputNames(document: WorkflowDocument, resolve: SchemaResolver, diagnostic: Diagnostic): {
  readonly input: string; readonly sender: string; readonly senderIsInputs?: boolean
} | undefined {
  const target = listInputTarget(document, diagnostic, resolve)
  if (target === undefined) return undefined
  const resolver = documentNodeResolver(document, resolve)
  const schema = resolver(target.graph.id, target.node, target.instancePath)
  const row = schema === undefined ? undefined : elabInputsOf(elaborateInterface(schema, target.node,
    buildGraphConnectivity(target.graph)(target.node.id))).find((row) => row.address.port === target.port)
  const name = row?.spec.displayName ?? target.port
  let from = target.from
  const visited = new Set<string>()
  while (from !== undefined && 'reroute' in from && !visited.has(from.reroute)) {
    visited.add(from.reroute)
    const id = from.reroute
    from = Object.values(target.graph.links).find((link) => 'reroute' in link.to && link.to.reroute === id)?.from
  }
  const source = from !== undefined && (isPortEndpoint(from) || isWidgetTapRef(from)) ? target.graph.nodes[from.node] : undefined
  return {
    input: typeof diagnostic.data?.['inputName'] === 'string' ? diagnostic.data['inputName'] : name.charAt(0).toUpperCase() + name.slice(1),
    ...(target.boundary === undefined ? {} : { senderIsInputs: true }),
    sender: typeof diagnostic.data?.['senderName'] === 'string' ? diagnostic.data['senderName']
      : source?.title || (source === undefined ? undefined : resolver(target.graph.id, source, target.instancePath)?.displayName) || source?.type || '',
  }
}

export function listInputActions(document: WorkflowDocument, resolve: SchemaResolver, diagnostic: Diagnostic): readonly ListInputRepair[] {
  const target = listInputTarget(document, diagnostic, resolve)
  if (target?.from === undefined) return []
  const current = solveOccurrenceTypes(document, resolve, target.graph.id, target.instancePath)
  if (!current?.diagnostics.some((item) => listInputDirection(item) === listInputDirection(diagnostic)
    && item.anchor?.port?.node === target.node.id && item.anchor.port.port === target.port)) return []
  return listInputDirection(diagnostic) === 'list'
    ? ['repeat-items', ...(repairNode(resolve, 'use-one-item') === undefined ? [] : ['use-one-item' as const])]
    : repairNode(resolve, 'put-in-list') === undefined ? [] : ['put-in-list']
}

/** Insertion and the two replacement deliveries are one undoable command. */
export function listInputInsertion(document: WorkflowDocument, resolve: SchemaResolver, diagnostic: Diagnostic,
  action: Exclude<ListInputRepair, 'repeat-items'>, nodeId: string,
  position: { readonly x: number; readonly y: number }): CommandInvocation | undefined {
  if (!listInputActions(document, resolve, diagnostic).includes(action)) return undefined
  const target = listInputTarget(document, diagnostic, resolve)!
  if (target.link === undefined && target.net === undefined && target.boundary === undefined) return undefined
  const graphId = target.graph.id
  const inserted = repairNode(resolve, action)!
  const { schema, output, index } = inserted
  const type = schema.type
  const dynamic = initialDynamicStateOf(schema)
  const node = { id: asNodeId(nodeId), type, values: defaultValuesOf(schema) as Record<string, Json>, dynamic }
  // A part may name a growing group; the repair wires its first member.
  const input = elabInputsOf(elaborateInterface(schema, node, EMPTY_CONNECTIVITY)).find((row) =>
    row.address.port === inserted.input || row.address.port.startsWith(`${inserted.input}.`))?.address.port
  if (input === undefined) return undefined
  let replace: CommandInvocation[]
  if (target.boundary !== undefined) {
    const { binds, id: itemId } = target.boundary
    replace = binds.kind === 'port' && binds.node === target.node.id && binds.port === target.port
      ? [{ command: 'boundary.setBinding', params: { graphId, side: 'inputs', itemId, node: nodeId, port: input } }]
      : [
        { command: 'boundary.removeBinding', params: { graphId, itemId, node: target.node.id, port: target.port } },
        { command: 'boundary.addBinding', params: { graphId, itemId, node: nodeId, port: input } },
      ]
  } else {
    replace = [
      target.link === undefined
        ? { command: 'net.disconnectInput', params: { graphId, netId: target.net!.id, to: { node: target.node.id, port: target.port } } }
        : { command: 'link.disconnect', params: { graphId, linkId: target.link.id } },
      { command: 'link.connect', params: { graphId, from: target.from as unknown as Json, to: { node: nodeId, port: input } } },
    ]
  }
  return { command: 'batch', params: { invocations: [
    { command: 'node.add', params: { graphId, type, position, values: { ...node.values, ...(index === undefined ? {} : { [index]: 0 }) }, dynamic } },
    ...replace,
    { command: 'link.connect', params: { graphId, from: { node: nodeId, port: output }, to: { node: target.node.id, port: target.port } } },
  ] } as unknown as Json }
}
