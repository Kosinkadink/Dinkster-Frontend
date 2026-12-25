/**
 * Generation settings found in the workflow behind a node (Save Image's
 * settings text): the engine and a node's execute() cannot see other nodes,
 * so the editor finds each value and sends it as a stored value when a run is
 * queued.
 *
 * From the node's input the walk follows wires backwards, breadth first,
 * through IMAGE and LATENT inputs to the nearest sampler: a node with steps,
 * cfg, sampler_name and scheduler inputs, an INT input marked as a seed,
 * positive and negative CONDITIONING inputs and a model MODEL input. A node
 * with a MODEL input and a LATENT output that is not a sampler ends its
 * branch with nothing, so an earlier pass is never reported. Two different
 * samplers equally near find nothing.
 *
 * The walk stays inside one occurrence of one graph: a muted or bypassed
 * node, a subgraph node or a subgraph boundary on the way finds nothing, and
 * inside a repeating region the seed is not found. Only document-static
 * values count: a stored value, or the value a wire carries from another
 * field. Each use of a subgraph reads its own values.
 */

import { boundaryItems, type GraphDef, type Json, type NodeData, type WorkflowDocument } from './format/document.js'
import { asNodeId, asPortId } from './ids.js'
import { subgraphDefIdOf } from './invariants.js'
import { occurrenceWalker, type OccurrencePlace } from './companion.js'
import { buildGraphConnectivity, elabInputsOf, elabOutputsOf, elaborateInterface, type ElaboratedInput } from './schema/elaborate.js'
import { widgetValueOf } from './schema/widget-value.js'
import { type NodeSchema, type TypeExpr, type UpstreamSetting } from './schema/model.js'
import { isCanonicalUnsafeInteger } from './schema/numeric-step.js'
import { isAssetRefValue } from './schema/widget-defaults.js'

/** Something on the way the walk cannot see through: nothing is found. */
const BLOCKED = Symbol('blocked')

interface NodeView {
  readonly node: NodeData
  readonly inputs: readonly ElaboratedInput[]
  readonly outputTypes: readonly TypeExpr[]
}

interface Producer {
  readonly node: string
  readonly port: string
}

const isType = (type: TypeExpr, name: string): boolean => type.kind === 'concrete' && type.name === name

/**
 * The value of `setting` found in the workflow feeding `input` of node
 * `nodeId` in one occurrence of its graph, or undefined when it is not found.
 */
export function findUpstreamSetting(
  document: WorkflowDocument,
  resolve: (nodeType: string) => NodeSchema | undefined,
  place: OccurrencePlace,
  nodeId: string,
  input: string,
  setting: UpstreamSetting,
): Json | undefined {
  const { graphId } = place
  const walker = occurrenceWalker(document, resolve)
  // The nodes with the values and choices they have in this use of the graph.
  const def = walker.graphOf(place)
  const start = def?.nodes[nodeId]
  if (def === undefined || start === undefined || blocks(start)) return undefined
  if (setting === 'seed' && repeats(document, graphId, new Set())) return undefined
  const connectivity = buildGraphConnectivity(def)
  const views = new Map<string, NodeView | typeof BLOCKED>()
  const viewOf = (id: string): NodeView | typeof BLOCKED => {
    let view = views.get(id)
    if (view !== undefined) return view
    const node = def.nodes[id]
    const schema = node === undefined || blocks(node) ? undefined : resolve(node.type)
    if (node === undefined || schema === undefined) view = BLOCKED
    else {
      const elaborated = elaborateInterface(schema, node, connectivity(node.id), { promoteGhosts: false })
      view = { node, inputs: elabInputsOf(elaborated), outputTypes: elabOutputsOf(elaborated).map((output) => output.spec.type) }
    }
    views.set(id, view)
    return view
  }
  // The walk stays inside this graph: a wire through its boundary, or from a
  // node of another occurrence, ends the branch with nothing.
  const arriving = (node: string, port: string) => {
    const traced = walker.arrivingAt({ ...place, nodeId: node, inputId: port })?.trace
    const inside = traced !== undefined && traced.origin.graphId === graphId
      && JSON.stringify(traced.origin.instancePath) === JSON.stringify(place.instancePath)
    return { traced, inside }
  }
  const producerOf = (node: string, port: string): Producer | undefined | typeof BLOCKED => {
    if (boundaryFed(def, node, port)) return BLOCKED
    const { traced, inside } = arriving(node, port)
    if (traced?.source.kind !== 'producer') return undefined
    return inside && 'output' in traced.origin ? { node: traced.origin.node, port: traced.origin.output } : BLOCKED
  }
  /** What a field holds before any run: stored, or carried by its wire from another field. */
  const staticValue = (node: string, port: string): Json | undefined => {
    if (boundaryFed(def, node, port)) return undefined
    if (walker.arrivingAt({ ...place, nodeId: node, inputId: port }) === undefined) return def.nodes[node]?.values[port]
    const { traced, inside } = arriving(node, port)
    return inside && traced?.source.kind === 'literal' ? traced.source.value : undefined
  }

  const sampler = nearestSampler(viewOf, producerOf, nodeId, input)
  if (sampler === undefined) return undefined
  const inputOf = (id: string) => sampler.inputs.find((item) => item.address.port === id)
  const id = sampler.node.id
  switch (setting) {
    case 'seed': {
      const value = staticValue(id, sampler.inputs.find((item) => item.spec.seed === true)!.address.port)
      return (typeof value === 'number' && Number.isSafeInteger(value)) || isCanonicalUnsafeInteger(value) ? value : undefined
    }
    case 'steps': {
      const value = staticValue(id, 'steps')
      return typeof value === 'number' && Number.isSafeInteger(value) ? value : undefined
    }
    case 'cfg': {
      const value = staticValue(id, 'cfg')
      return typeof value === 'number' && Number.isFinite(value) ? value : undefined
    }
    case 'sampler':
    case 'scheduler': {
      const value = staticValue(id, setting === 'sampler' ? 'sampler_name' : 'scheduler')
      return typeof value === 'string' ? value : undefined
    }
    case 'prompt':
    case 'negative_prompt': {
      const source = onlySource(viewOf, producerOf, id, inputOf(setting === 'prompt' ? 'positive' : 'negative')!.address.port, 'CONDITIONING', true)
      if (source === undefined) return undefined
      const texts = source.inputs.filter((item) => isType(item.spec.type, 'STRING') && item.spec.widget?.options['multiline'] === true)
      if (texts.length !== 1) return undefined
      const value = staticValue(source.node.id, texts[0]!.address.port)
      return typeof value === 'string' ? value : undefined
    }
    case 'model': {
      const source = onlySource(viewOf, producerOf, id, inputOf('model')!.address.port, 'MODEL', false)
      if (source === undefined) return undefined
      const assets = source.inputs.filter((item) => widgetValueOf(item.spec.widget) === 'file' && item.spec.widget?.kind?.startsWith('model/') === true)
      if (assets.length !== 1) return undefined
      const value = staticValue(source.node.id, assets[0]!.address.port)
      return isAssetRefValue(value) ? value as unknown as Json : undefined
    }
  }
}

/** A node the walk cannot look into: not running as itself, or a subgraph. */
const blocks = (node: NodeData): boolean =>
  (node.mode ?? 'active') !== 'active' || subgraphDefIdOf(node.type) !== undefined

/** Whether a boundary input of the definition drives this inner input. */
function boundaryFed(def: GraphDef, node: string, port: string): boolean {
  return boundaryItems(def.boundary, 'inputs').some((item) => [item.binds, ...(item.alsoBinds ?? [])].some((binds) =>
    binds.node === node && binds.port !== undefined && (binds.port === port || port.startsWith(`${binds.port}.`))))
}

declare const __DINKSTER_COMPARE_INTERFACES__: boolean
const comparing = typeof __DINKSTER_COMPARE_INTERFACES__ !== 'undefined' && __DINKSTER_COMPARE_INTERFACES__

/** For each definition, the graphs that use it as a subgraph and whether any use is a region. */
type DefinitionUses = ReadonlyMap<string, { region: boolean; readonly users: Set<string> }>

function definitionUsesOf(graphs: WorkflowDocument['graphs']): DefinitionUses {
  const uses = new Map<string, { region: boolean; readonly users: Set<string> }>()
  for (const graph of Object.values(graphs)) {
    for (const node of Object.values(graph.nodes)) {
      const definition = subgraphDefIdOf(node.type)
      if (definition === undefined) continue
      let entry = uses.get(definition)
      if (entry === undefined) uses.set(definition, entry = { region: false, users: new Set() })
      if (node.region !== undefined) entry.region = true
      entry.users.add(graph.id)
    }
  }
  return uses
}

// Read once for a set of graphs: an edit to any node replaces the `graphs` object.
const definitionUses = new WeakMap<WorkflowDocument['graphs'], DefinitionUses>()

/** Whether the definition runs once per round of a region, directly or nested in one. */
function repeats(document: WorkflowDocument, graphId: string, seen: Set<string>): boolean {
  let uses = definitionUses.get(document.graphs)
  if (uses === undefined) definitionUses.set(document.graphs, uses = definitionUsesOf(document.graphs))
  else if (comparing && JSON.stringify([...definitionUsesOf(document.graphs)].map(([id, entry]) => [id, entry.region, [...entry.users]])) !==
      JSON.stringify([...uses].map(([id, entry]) => [id, entry.region, [...entry.users]]))) {
    throw new Error('A graph was edited in place after its subgraph uses were read')
  }
  const within = (id: string): boolean => {
    if (seen.has(id)) return false
    seen.add(id)
    const entry = uses.get(id)
    return entry !== undefined && (entry.region || [...entry.users].some(within))
  }
  return within(graphId)
}

function isSampler(view: NodeView): boolean {
  const has = (id: string, type?: string) =>
    view.inputs.some((item) => item.address.port === id && (type === undefined || isType(item.spec.type, type)))
  return has('steps') && has('cfg') && has('sampler_name') && has('scheduler')
    && view.inputs.some((item) => item.spec.seed === true && isType(item.spec.type, 'INT'))
    && has('positive', 'CONDITIONING') && has('negative', 'CONDITIONING') && has('model', 'MODEL')
}

type ViewOf = (id: string) => NodeView | typeof BLOCKED
type ProducerOf = (node: string, port: string) => Producer | undefined | typeof BLOCKED

/** The one sampler nearest the input through IMAGE and LATENT inputs, or undefined. */
function nearestSampler(viewOf: ViewOf, producerOf: ProducerOf, nodeId: string, input: string): NodeView | undefined {
  const first = producerOf(nodeId, input)
  if (first === BLOCKED) return undefined
  const seen = new Set<string>([nodeId])
  let level = first === undefined ? [] : [first.node]
  while (level.length > 0) {
    const samplers = new Set<NodeView>()
    const next: string[] = []
    for (const id of level) {
      if (seen.has(id)) continue
      seen.add(id)
      const view = viewOf(id)
      if (view === BLOCKED) return undefined
      if (isSampler(view)) {
        samplers.add(view)
        continue
      }
      // Another pass over the latent: what came before it is not this image's setting.
      if (view.inputs.some((item) => isType(item.spec.type, 'MODEL')) && view.outputTypes.some((type) => isType(type, 'LATENT'))) continue
      for (const item of view.inputs) {
        if (!isType(item.spec.type, 'IMAGE') && !isType(item.spec.type, 'LATENT')) continue
        const producer = producerOf(id, item.address.port)
        if (producer === BLOCKED) return undefined
        if (producer !== undefined) next.push(producer.node)
      }
    }
    if (samplers.size > 0) return samplers.size === 1 ? [...samplers][0] : undefined
    level = next
  }
  return undefined
}

/**
 * The one node with no `type` input reached backwards from the input through
 * `type` inputs, or undefined. With `sameName`, a node is followed only through
 * the input named like the output the walk came through, such as a ControlNet's
 * positive; a node without one changes what it passes on, such as Conditioning
 * Zero Out, so nothing is found.
 */
function onlySource(viewOf: ViewOf, producerOf: ProducerOf, nodeId: string, input: string, type: string, sameName: boolean): NodeView | undefined {
  const sources = new Set<NodeView>()
  const seen = new Set<string>()
  const queue: Producer[] = []
  const follow = (node: string, port: string): boolean => {
    const producer = producerOf(node, port)
    if (producer === BLOCKED) return false
    if (producer !== undefined) queue.push(producer)
    return true
  }
  if (!follow(nodeId, input)) return undefined
  while (queue.length > 0) {
    const { node, port } = queue.shift()!
    const key = JSON.stringify([node, port])
    if (seen.has(key)) continue
    seen.add(key)
    const view = viewOf(node)
    if (view === BLOCKED) return undefined
    const typed = view.inputs.filter((item) => isType(item.spec.type, type))
    if (typed.length === 0) {
      sources.add(view)
      continue
    }
    if (!sameName) {
      for (const item of typed) if (!follow(node, item.address.port)) return undefined
      continue
    }
    const same = typed.find((item) => item.address.port === port)
    if (same === undefined || !follow(node, same.address.port)) return undefined
  }
  return sources.size === 1 ? [...sources][0] : undefined
}
