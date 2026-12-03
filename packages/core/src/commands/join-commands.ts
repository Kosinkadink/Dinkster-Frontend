import { canonicalJson, fnv1a64 } from '../compile/hash.js'
import { boundaryItems, withBoundaryItems, type Json, type WorkflowDocument } from '../format/document.js'
import { asNodeId, asPortId, isPortEndpoint, isRerouteRef, type LinkEndpoint } from '../ids.js'
import { rerouteBoundaryInput } from '../reroute.js'
import type { ResolvedReplacementJoin } from '../replace/join.js'
import { commandError as err, ensureCommandViewGraph, isCommandObject as object } from './command-support.js'
import type { CommandDefinition } from './contract.js'

export interface JoinRelay {
  readonly type: string
  readonly input: string
  readonly output: string
  readonly values: Readonly<Record<string, Json>>
  readonly controller?: 'fixed' | 'increment' | 'decrement' | 'randomize'
}

export interface OutputJoinPlan {
  readonly graphId: string
  readonly nodeId: string
  readonly sourceGuard: string
  readonly acceptanceGuard: string
  readonly schemaGuards: readonly { readonly type: string; readonly hash: string }[]
  readonly joins: readonly ResolvedReplacementJoin[]
  /** One relay per input, shared by all its joined outputs. */
  readonly relays: Readonly<Record<string, JoinRelay>>
}

export const outputJoinSourceGuard = (doc: WorkflowDocument, graphId: string): string =>
  fnv1a64(canonicalJson({ graphId, graphs: doc.graphs, occurrences: doc.occurrenceTopologies ?? {} }))

const strings = (value: Json | undefined): value is readonly string[] =>
  Array.isArray(value) && value.every((item) => typeof item === 'string')
const endpoint = (value: Json | undefined): boolean =>
  object(value) &&
  ((Object.keys(value).length === 1 && typeof value.reroute === 'string') ||
    (Object.keys(value).length === 2 &&
      typeof value.node === 'string' &&
      (typeof value.port === 'string' || typeof value.tap === 'string')))
const source = (value: Json | undefined): boolean =>
  object(value) &&
  ((value.kind === 'endpoint' && endpoint(value.endpoint)) ||
    (value.kind === 'boundary' && typeof value.item === 'string') ||
    (value.kind === 'literal' &&
      Object.hasOwn(value, 'value') &&
      typeof value.type === 'string' &&
      typeof value.input === 'string' &&
      typeof value.output === 'string'))
const relay = (value: Json): boolean =>
  object(value) &&
  typeof value.type === 'string' &&
  value.type.length > 0 &&
  !value.type.startsWith('#') &&
  typeof value.input === 'string' &&
  typeof value.output === 'string' &&
  object(value.values) &&
  (value.controller === undefined ||
    ['fixed', 'increment', 'decrement', 'randomize'].includes(String(value.controller)))

export const JOIN_COMMANDS: readonly CommandDefinition[] = [
  {
    id: 'node.joinOutputs',
    run(doc, params, tx, context) {
      const p = object(params) && object(params.plan) ? params.plan : undefined
      if (
        p === undefined ||
        typeof p.graphId !== 'string' ||
        typeof p.nodeId !== 'string' ||
        typeof p.sourceGuard !== 'string' ||
        typeof p.acceptanceGuard !== 'string' ||
        !Array.isArray(p.schemaGuards) ||
        !p.schemaGuards.every(
          (guard) => object(guard) && typeof guard.type === 'string' && typeof guard.hash === 'string',
        ) ||
        !Array.isArray(p.joins) ||
        !object(p.relays) ||
        !Object.values(p.relays).every(relay) ||
        !p.joins.every(
          (join) =>
            object(join) &&
            typeof join.input === 'string' &&
            typeof join.output === 'string' &&
            source(join.source) &&
            strings(join.links) &&
            strings(join.nets) &&
            strings(join.boundaries),
        )
      )
        return [err('params.invalid', 'The wire-joining plan is incomplete. Try the action again.')]
      const plan = p as unknown as OutputJoinPlan
      const graph = doc.graphs[plan.graphId]
      if (graph?.nodes[plan.nodeId] === undefined || outputJoinSourceGuard(doc, plan.graphId) !== plan.sourceGuard)
        return [err('join.stale', 'The node or its wires changed. Try joining its wires again.')]
      if (context.kind === 'initial') {
        const resolve = context.schemaResolverFor?.(doc)
        if (resolve === undefined)
          return [err('join.schema', 'The node definitions are not available. Try the action again.')]
        if (fnv1a64(canonicalJson(resolve.typeAcceptance?.() ?? null)) !== plan.acceptanceGuard)
          return [err('join.stale', 'The accepted wire types changed. Try joining its wires again.')]
        for (const guard of plan.schemaGuards) {
          if (fnv1a64(canonicalJson(resolve(guard.type) ?? null)) !== guard.hash)
            return [err('join.stale', 'A node definition changed. Try joining its wires again.')]
        }
      }
      const graphId = plan.graphId
      const seen = new Set<string>()
      for (const join of plan.joins) {
        if (seen.has(join.output)) return [err('params.invalid', 'An output has more than one wire-joining rule.')]
        seen.add(join.output)
        for (const id of join.links) {
          const from = graph.links[id]?.from
          if (from === undefined || !isPortEndpoint(from) || from.node !== plan.nodeId || from.port !== join.output)
            return [err('join.stale', 'An output wire changed. Try joining its wires again.')]
        }
        for (const id of join.nets) {
          const from = graph.nets[id]?.source
          if (from?.node !== plan.nodeId || from.port !== join.output)
            return [err('join.stale', 'An output wire changed. Try joining its wires again.')]
        }
        for (const id of join.boundaries) {
          const binding = boundaryItems(graph.boundary, 'outputs').find((item) => item.id === id)?.binds
          if (binding?.kind !== 'port' || binding.node !== plan.nodeId || binding.port !== join.output)
            return [err('join.stale', 'An exposed output changed. Try joining its wires again.')]
        }
        if (
          (join.source.kind !== 'endpoint' || !isPortEndpoint(join.source.endpoint)) &&
          plan.relays[join.input] === undefined
        )
          return [err('params.invalid', 'An input value cannot be kept by this wire-joining plan.')]
      }

      // Like ordinary replacement helpers, these identities belong to the
      // source node. Planning and shared replay must name the same helpers.
      const allocated = new Set<string>()
      for (const input of Object.keys(plan.relays)) {
        const node = `${plan.nodeId}:join:${input}`
        for (const id of [node, `${node}:link`]) {
          if (allocated.has(id) || graph.nodes[id] !== undefined || graph.links[id] !== undefined ||
              graph.nets[id] !== undefined || graph.reroutes[id] !== undefined)
            return [err('join.collision', 'A value node already uses this name. Try the action after removing it.')]
          allocated.add(id)
        }
      }
      const sources = new Map<string, LinkEndpoint>()
      let inputItems = [...boundaryItems(graph.boundary, 'inputs')]
      const position = doc.view.graphs[graphId]?.nodes[plan.nodeId]?.position ?? { x: 0, y: 0 }
      for (const join of plan.joins) {
        if (sources.has(join.input)) continue
        const spec = plan.relays[join.input]
        if (spec === undefined) {
          if (join.source.kind !== 'endpoint')
            return [err('params.invalid', 'An input has no source in this wire-joining plan.')]
          sources.set(join.input, join.source.endpoint)
          continue
        }
        const id = `${plan.nodeId}:join:${join.input}`
        const input = { node: asNodeId(id), port: asPortId(spec.input) }
        const output = { node: asNodeId(id), port: asPortId(spec.output) }
        tx.set(['graphs', graphId, 'nodes', id], {
          id,
          type: spec.type,
          values: spec.values,
          ...(spec.controller === undefined ? {} : { controllers: { [spec.input]: spec.controller } }),
        })
        ensureCommandViewGraph(tx, graphId)
        tx.set(['view', 'graphs', graphId, 'nodes', id], {
          position: { x: position.x + 320, y: position.y + sources.size * 180 },
        })
        const connect = (from: LinkEndpoint, to: LinkEndpoint): void => {
          const link = `${id}:link`
          tx.set(['graphs', graphId, 'links', link], { id: link, from, to } as unknown as Json)
        }
        const entering =
          join.source.kind === 'endpoint' && isRerouteRef(join.source.endpoint)
            ? rerouteBoundaryInput(graph, join.source.endpoint.reroute)
            : undefined
        const routedBinding =
          entering === undefined
            ? undefined
            : [entering.binds, ...(entering.alsoBinds ?? [])].find(
                (binding) => binding.kind === 'port' && binding.node === plan.nodeId && binding.port === join.input,
              )
        const enteringRoute = routedBinding?.viaReroute
        if (join.source.kind === 'endpoint') {
          if (enteringRoute === undefined) connect(join.source.endpoint, input)
          else connect(output, { reroute: enteringRoute })
        }
        if (join.source.kind === 'boundary') {
          const itemId = join.source.item
          const item = inputItems.find((item) => item.id === itemId)
          if (item === undefined) return [err('join.stale', 'An exposed input changed. Try joining its wires again.')]
        }
        inputItems = inputItems.map((item) => {
          const rebind = (binding: typeof item.binds): typeof item.binds => {
            if (binding.kind !== 'port' || binding.node !== plan.nodeId || binding.port !== join.input) return binding
            const { viaReroute, ...direct } = binding
            return {
              ...direct,
              node: input.node,
              port: input.port,
              ...(enteringRoute !== undefined || viaReroute === undefined ? {} : { viaReroute }),
            }
          }
          return {
            ...item,
            binds: rebind(item.binds),
            ...(item.alsoBinds === undefined ? {} : { alsoBinds: item.alsoBinds.map(rebind) }),
          }
        })
        // Keep the original input live until a later replacement consumes it.
        // In particular, a controller is advanced once, on its new value node.
        if (join.source.kind !== 'endpoint') {
          connect(output, { node: asNodeId(plan.nodeId), port: asPortId(join.input) })
          if (graph.nodes[plan.nodeId]!.controllers?.[join.input] !== undefined)
            tx.remove(['graphs', graphId, 'nodes', plan.nodeId, 'controllers', join.input])
        }
        sources.set(join.input, output)
      }
      for (const join of plan.joins) {
        const from = sources.get(join.input)!
        for (const id of join.links) tx.set(['graphs', graphId, 'links', id, 'from'], from as unknown as Json)
        for (const id of join.nets) tx.set(['graphs', graphId, 'nets', id, 'source'], from as unknown as Json)
      }
      if (graph.boundary !== undefined) {
        let boundary = withBoundaryItems(graph.boundary, 'inputs', inputItems)
        boundary = withBoundaryItems(
          boundary,
          'outputs',
          boundaryItems(boundary, 'outputs').map((item) => {
            const join = plan.joins.find((join) => join.boundaries.includes(item.id))
            if (join === undefined) return item
            const from = sources.get(join.input)!
            if (!isPortEndpoint(from)) return item
            return {
              ...item,
              binds: {
                kind: 'port',
                node: from.node,
                port: from.port,
                ...(item.binds.viaReroute === undefined ? {} : { viaReroute: item.binds.viaReroute }),
              },
            }
          }),
        )
        tx.set(['graphs', graphId, 'boundary'], boundary as unknown as Json)
      }
      return []
    },
  },
]
