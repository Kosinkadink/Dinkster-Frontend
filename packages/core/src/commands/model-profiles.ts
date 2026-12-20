import type { GraphDef, NodeData, WorkflowDocument } from '../format/document.js'
import { asPortId, portRefKey } from '../ids.js'
import { buildRerouteIndex, traceEndpoint } from '../reroute.js'
import { nodeAdjacency } from '../selection-execution.js'
import type { SchemaResolver } from '../schema/derive-boundary.js'
import { buildGraphConnectivity } from '../schema/elaborate.js'
import type { NodeSchema } from '../schema/model.js'
import { isAssetRefValue } from '../schema/widget-defaults.js'
import { commandError, isCommandObject } from './command-support.js'
import type { CommandDefinition, TransactionBuilder } from './contract.js'
import type { NodeAt } from './start-state.js'

type Profile = NonNullable<NodeSchema['modelProfiles']>[number]

function connectedProfile(graph: GraphDef, node: NodeData, resolve: SchemaResolver): Profile | undefined {
  const index = buildRerouteIndex(graph)
  return resolve(node.modelProfile?.source ?? node.type)?.modelProfiles?.find(profile => {
    const key = portRefKey({ node: node.id, port: asPortId(profile.input) })
    const from = index.inputDriverOf.get(key)?.from ?? index.netSourceOf.get(key)
    if (!from) return false
    const trace = traceEndpoint(graph, from, index)
    const source = trace.kind === 'output' ? graph.nodes[trace.ref.node] : undefined
    if (!source) return false
    return profile.sourceTypes.includes(source.type) || Object.values(source.values).some(value =>
      isAssetRefValue(value) && profile.filenames.includes(value.name.split(/[\\/]/).at(-1)!))
  })
}

function changes(graph: GraphDef, node: NodeData, profile: Profile) {
  const connected = buildGraphConnectivity(graph)(node.id)
  return Object.fromEntries(Object.entries(profile.defaults).filter(([key, value]) =>
    node.modelProfile?.eligible.includes(key) && !connected.isInputConnected(key) &&
    !connected.isInputBound?.(key) && node.values[key] !== value))
}

/** Only a new node can opt in. Opening or migrating an old document never seeds eligibility. */
export function storeModelProfiles(before: WorkflowDocument, tx: TransactionBuilder, resolve: SchemaResolver, touched: NodeAt[]): void {
  const targets = new Map<string, NodeAt>()
  for (const at of touched) {
    const { graphId, nodeId } = at
    const graph = tx.current.graphs[graphId]
    const node = graph?.nodes[nodeId]
    if (!graph || !node) continue
    const previous = before.graphs[graphId]?.nodes[nodeId]
    if (node.modelProfile) {
      const eligible = node.modelProfile.eligible.filter(key => !previous || previous.values[key] === node.values[key])
      if (eligible.length !== node.modelProfile.eligible.length)
        tx.set(['graphs', graphId, 'nodes', nodeId, 'modelProfile', 'eligible'], eligible)
      targets.set(JSON.stringify([graphId, nodeId]), at)
    }
    if (previous && previous.values !== node.values && Object.entries(node.values).some(([key, value]) =>
      previous.values[key] !== value && isAssetRefValue(value))) {
      for (const id of nodeAdjacency(graph).forward.get(nodeId) ?? []) {
        if (graph.nodes[id]?.modelProfile) targets.set(JSON.stringify([graphId, id]), { graphId, nodeId: id })
      }
    }
  }
  for (const { graphId, nodeId } of targets.values()) {
    const graph = tx.current.graphs[graphId]!
    const node = graph.nodes[nodeId]!
    const state = node.modelProfile!
    const profile = connectedProfile(graph, node, resolve)
    if (!profile || state.family === profile.family) continue
    const path = ['graphs', graphId, 'nodes', nodeId]
    if (state.family === undefined) {
      for (const [key, value] of Object.entries(changes(graph, node, profile))) tx.set([...path, 'values', key], value)
    }
    tx.set([...path, 'modelProfile', 'family'], profile.family)
  }
}

export function modelProfileOffer(doc: WorkflowDocument, resolve: SchemaResolver, at: NodeAt) {
  const graph = doc.graphs[at.graphId]
  const node = graph?.nodes[at.nodeId]
  if (!graph || !node?.modelProfile?.family) return
  const profile = connectedProfile(graph, node, resolve)
  if (!profile || profile.family !== node.modelProfile.family) return
  const values = changes(graph, node, profile)
  if (Object.keys(values).length) return { ...at, family: profile.family, values }
}

export const applyModelProfile: CommandDefinition = {
  id: 'node.applyModelProfile',
  run(doc, params, tx, context) {
    if (!isCommandObject(params) || typeof params.graphId !== 'string' || typeof params.nodeId !== 'string')
      return [commandError('params.invalid', 'Expected a model profile target')]
    const resolve = context.kind === 'initial' && context.schemaResolverFor?.(doc)
    const { graphId, nodeId } = params
    const offer = resolve && modelProfileOffer(doc, resolve, { graphId, nodeId })
    if (!offer || offer.family !== params.family) return []
    for (const [key, value] of Object.entries(offer.values)) tx.set(['graphs', graphId, 'nodes', nodeId, 'values', key], value)
    return []
  },
}
