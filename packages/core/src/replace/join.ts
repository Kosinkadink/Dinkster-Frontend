import { diag, type Diagnostic } from '../diagnostics.js'
import { boundaryItems, type BoundaryItem, type ControllerMode, type GraphDef, type Json } from '../format/document.js'
import { ownJson } from '../format/json.js'
import { asPortId, isPortEndpoint, isRerouteRef, isWidgetTapRef, sameEndpoint, type LinkEndpoint } from '../ids.js'
import { primitiveForField, primitiveOf } from '../primitive.js'
import { buildGraphConnectivity, elabInputsOf, elabOutputsOf, elaborateInterface } from '../schema/elaborate.js'
import type { NodeSchema } from '../schema/model.js'
import { readWhenUnset } from '../schema/widget-defaults.js'
import type { ReplacementJoin } from './import-model.js'

export type ReplacementJoinSource =
  | { readonly kind: 'endpoint'; readonly endpoint: LinkEndpoint }
  | { readonly kind: 'boundary'; readonly item: string }
  | {
      readonly kind: 'literal'
      readonly value: Json
      readonly type: string
      readonly input: string
      readonly output: string
      readonly controller?: ControllerMode
    }

export interface ResolvedReplacementJoin {
  readonly input: string
  readonly output: string
  readonly source: ReplacementJoinSource
  readonly links: readonly string[]
  readonly nets: readonly string[]
  readonly boundaries: readonly string[]
}

export type ReplacementJoinResolution =
  | { readonly ok: true; readonly joins: readonly ResolvedReplacementJoin[] }
  | { readonly ok: false; readonly diagnostics: readonly Diagnostic[] }

/**
 * Resolve exact pass-through sources before either removing or replacing a
 * node. Nothing is allocated or changed here. Boundary inputs remain inputs,
 * not their definition defaults; literal sources name a typed primitive so
 * fan-out never falls back to each consumer's own default.
 */
export function resolveReplacementJoins(
  graph: GraphDef,
  nodeId: string,
  sourceSchema: NodeSchema,
  joins: readonly ReplacementJoin[],
  schemas: Iterable<NodeSchema>,
  retainedOutputs: ReadonlySet<string> = new Set(),
): ReplacementJoinResolution {
  const fail = (code: string, message: string): ReplacementJoinResolution => ({
    ok: false,
    diagnostics: [diag('error', 'import', `import.join.${code}`, message)],
  })
  const node = graph.nodes[nodeId]
  if (node === undefined || node.type !== sourceSchema.type)
    return fail('source', 'The node no longer matches its import rule. Import it again.')

  const iface = elaborateInterface(sourceSchema, node, buildGraphConnectivity(graph)(node.id))
  const inputs = new Map(
    elabInputsOf(iface)
      .filter((input) => input.inactiveOption !== true)
      .map((input) => [input.address.port as string, input]),
  )
  const outputs = new Set(
    elabOutputsOf(iface)
      .filter((output) => output.wireable !== false)
      .map((output) => output.address.port as string),
  )
  const byOutput = new Map<string, ReplacementJoin>()
  for (const join of joins) {
    if (!inputs.has(join.input)) return fail('port', `This node has no ${join.input} input.`)
    if (!outputs.has(join.output)) return fail('port', `This node has no ${join.output} output.`)
    if (byOutput.has(join.output) || retainedOutputs.has(join.output))
      return fail('ambiguous', 'The import rule gives an output more than one destination.')
    byOutput.set(join.output, join)
  }

  const allLinks = Object.values(graph.links)
  const allNets = Object.values(graph.nets)
  const boundaryInputs = boundaryItems(graph.boundary, 'inputs')
  const boundaryOutputs = boundaryItems(graph.boundary, 'outputs')
  const used = new Map<string, { links: string[]; nets: string[]; boundaries: string[]; consumer: string }>()
  const consumerName = (endpoint: LinkEndpoint): string => {
    if (isRerouteRef(endpoint)) {
      const pending = [endpoint.reroute as string]
      const visited = new Set<string>()
      while (pending.length > 0) {
        const id = pending.pop()!
        if (visited.has(id)) continue
        visited.add(id)
        for (const link of allLinks) {
          if (!isRerouteRef(link.from) || link.from.reroute !== id) continue
          if (isRerouteRef(link.to)) pending.push(link.to.reroute)
          else return consumerName(link.to)
        }
      }
      return 'a wire'
    }
    const target = graph.nodes[endpoint.node]
    const schema = available.find((schema) => schema.type === target?.type)
    return target?.title ?? schema?.displayName ?? 'another node'
  }
  const available = [...schemas]
  const use = (output: string, kind: 'links' | 'nets' | 'boundaries', id: string, consumer: string): void => {
    const row = used.get(output) ?? { links: [], nets: [], boundaries: [], consumer }
    row[kind].push(id)
    used.set(output, row)
  }
  for (const link of allLinks) {
    if (isPortEndpoint(link.from) && link.from.node === nodeId)
      use(link.from.port, 'links', link.id, consumerName(link.to))
  }
  for (const net of allNets) {
    if (net.source.node === nodeId && net.sinks.length > 0)
      use(net.source.port, 'nets', net.id, consumerName(net.sinks[0]!))
  }
  for (const item of boundaryOutputs) {
    if (item.binds.kind === 'port' && item.binds.node === nodeId)
      use(item.binds.port, 'boundaries', item.id, item.displayName ?? 'a subgraph output')
  }
  for (const [output, row] of used) {
    if (byOutput.has(output) || retainedOutputs.has(output)) continue
    const spec = elabOutputsOf(iface).find((item) => item.address.port === output)?.spec
    return fail(
      'unmapped',
      `Its ${spec?.displayName ?? output} output is still used by ${row.consumer}. Unplug it first.`,
    )
  }

  const inputBoundary = (input: string): BoundaryItem[] =>
    boundaryInputs.filter((item) =>
      [item.binds, ...(item.alsoBinds ?? [])].some(
        (binding) =>
          binding.kind === 'port' &&
          binding.node === nodeId &&
          binding.port === input &&
          binding.viaReroute === undefined,
      ),
    )

  // A source that depends on the removed node would feed its own consumer.
  // Include taps and reroutes, not only direct node-output links.
  const key = (endpoint: LinkEndpoint): string =>
    isRerouteRef(endpoint) ? `r:${endpoint.reroute}` : `n:${endpoint.node}`
  const edges = new Map<string, Set<string>>()
  const edge = (from: LinkEndpoint, to: LinkEndpoint): void => {
    const a = key(from)
    if (!edges.has(a)) edges.set(a, new Set())
    edges.get(a)!.add(key(to))
  }
  for (const link of allLinks) edge(link.from, link.to)
  for (const net of allNets) for (const sink of net.sinks) edge(net.source, sink)
  const descendants = new Set<string>()
  const pending = [`n:${nodeId}`]
  while (pending.length > 0) {
    const id = pending.pop()!
    if (descendants.has(id)) continue
    descendants.add(id)
    pending.push(...(edges.get(id) ?? []))
  }

  const result: ResolvedReplacementJoin[] = []
  for (const join of joins) {
    const consumers = used.get(join.output)
    if (consumers === undefined) continue
    const input = inputs.get(join.input)!
    const name = input.spec.displayName ?? join.input
    const target = { node: node.id, port: asPortId(join.input) }
    const drivers: ReplacementJoinSource[] = [
      ...allLinks
        .filter((link) => isPortEndpoint(link.to) && sameEndpoint(link.to, target))
        .map((link): ReplacementJoinSource => ({ kind: 'endpoint', endpoint: link.from })),
      ...allNets.flatMap((net) =>
        net.sinks
          .filter((sink) => sameEndpoint(sink, target))
          .map((): ReplacementJoinSource => ({ kind: 'endpoint', endpoint: net.source })),
      ),
      ...inputBoundary(join.input).map((item): ReplacementJoinSource => ({ kind: 'boundary', item: item.id })),
    ]
    if (drivers.length > 1)
      return fail('drivers', `Its ${name} input has more than one source. Keep one before joining its wires.`)
    let source = drivers[0]
    if (source?.kind === 'endpoint') {
      const seen = new Set<string>()
      let endpoint = source.endpoint
      for (;;) {
        if (!isWidgetTapRef(endpoint) && descendants.has(key(endpoint)))
          return fail('cycle', 'Joining these wires would make a loop. Unplug the return wire first.')
        if (isPortEndpoint(endpoint)) {
          if (graph.nodes[endpoint.node] === undefined)
            return fail('source', `Its ${name} input wire no longer has a source. Reconnect it before joining its wires.`)
          break
        }
        const identity = isRerouteRef(endpoint)
          ? `r:${endpoint.reroute}`
          : JSON.stringify(['tap', endpoint.node, endpoint.tap])
        if (seen.has(identity)) return fail('cycle', `Its ${name} input wire runs in a circle. Unplug the return wire first.`)
        seen.add(identity)
        let upstream: LinkEndpoint[]
        let boundary: BoundaryItem[]
        if (isRerouteRef(endpoint)) {
          const reroute = endpoint.reroute
          if (graph.reroutes[reroute] === undefined)
            return fail('source', `Its ${name} input wire no longer has a source. Reconnect it before joining its wires.`)
          upstream = allLinks
            .filter((link) => isRerouteRef(link.to) && link.to.reroute === reroute)
            .map((link) => link.from)
          boundary = boundaryInputs.filter((item) =>
            [item.binds, ...(item.alsoBinds ?? [])].some((binding) => binding.viaReroute === reroute),
          )
        } else {
          const tapped = { node: endpoint.node, port: endpoint.tap }
          upstream = [
            ...allLinks.filter((link) => sameEndpoint(link.to, tapped)).map((link) => link.from),
            ...allNets.filter((net) => net.sinks.some((sink) => sameEndpoint(sink, tapped))).map((net) => net.source),
          ]
          boundary = boundaryInputs.filter((item) =>
            [item.binds, ...(item.alsoBinds ?? [])].some(
              (binding) =>
                binding.kind === 'port' &&
                binding.node === tapped.node &&
                binding.port === tapped.port &&
                binding.viaReroute === undefined,
            ),
          )
          if (upstream.length === 0 && boundary.length === 0) {
            if (tapped.node === nodeId)
              return fail('cycle', 'Joining these wires would make a loop. Unplug the return wire first.')
            const tappedNode = graph.nodes[tapped.node]
            const tappedSchema = available.find((schema) => schema.type === tappedNode?.type)
            const field =
              tappedNode &&
              tappedSchema &&
              elabInputsOf(elaborateInterface(tappedSchema, tappedNode)).find(
                (input) => input.address.port === tapped.port && input.inactiveOption !== true,
              )
            if (field === undefined || field.spec.widget === undefined)
              return fail('source', `Its ${name} input wire no longer has a source. Reconnect it before joining its wires.`)
            break
          }
        }
        if (upstream.length + boundary.length !== 1)
          return fail('drivers', `Its ${name} input wire needs exactly one source before its wires can be joined.`)
        if (boundary.length === 1) break
        endpoint = upstream[0]!
      }
    }
    if (source === undefined) {
      const value = Object.hasOwn(node.values, join.input)
        ? node.values[join.input]
        : (input.derivedValue ?? readWhenUnset(input.spec))
      if (value === undefined)
        return fail(
          'value',
          `Its ${name} input has no source or value. Connect it or give it a value before joining its wires.`,
        )
      const owned = ownJson(value)
      if (!owned.ok) return fail('value', `Its ${name} input value cannot be kept on a wire. Give it a valid value first.`)
      const primitive = primitiveForField(available, input.spec)
      const shape = primitive === undefined ? undefined : primitiveOf(primitive)
      if (primitive === undefined || shape === undefined)
        return fail(
          'literal',
          `Its ${name} input value cannot be kept on a wire. Connect a value node before joining its wires.`,
        )
      const controller = node.controllers?.[join.input]
      source = {
        kind: 'literal',
        value: owned.value,
        type: primitive.type,
        input: shape.value.id,
        output: shape.output.id,
        ...(controller !== undefined ? { controller } : {}),
      }
    }
    result.push({
      input: join.input,
      output: join.output,
      source,
      links: consumers.links,
      nets: consumers.nets,
      boundaries: consumers.boundaries,
    })
  }
  return { ok: true, joins: result }
}
