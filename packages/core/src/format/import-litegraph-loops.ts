import type { LinkEndpoint } from '../ids.js'
import { traceEndpoint } from '../reroute.js'
import { deriveBoundarySchema } from '../schema/derive-boundary.js'
import {
  elaborateInterface,
  elabInputsOf,
  elabOutputsOf,
} from '../schema/elaborate.js'
import { solveGraphTypes } from '../schema/solve.js'
import { memberKeyAt } from '../schema/body.js'
import {
  cardinalityOf,
  inputsOf,
  outputsOf,
  scopeRowsOf,
  type NodeSchema,
  type TypeExpr,
} from '../schema/model.js'
import type {
  GraphDef,
  JsonObject,
  NodeData,
  RegionContract,
} from './document.js'

type Mutable = { [key: string]: any }

const endpointNode = (endpoint: Mutable): string | undefined =>
  typeof endpoint?.['node'] === 'string' ? endpoint['node'] : undefined

/** Persist source execution-list boundaries as ordinary, explicitly typed maps. */
export function convertLitegraphListConsumers(
  document: JsonObject,
  resolve: (type: string) => NodeSchema | undefined,
  graphId = 'g0',
  keptNodes: ReadonlySet<string> = new Set(),
): void {
  const doc = document as Mutable
  const graph = doc['graphs'][graphId] as Mutable
  const generated = new Map<string, NodeSchema>()
  const maps = new Map(Object.values(doc['graphs']).flatMap((definition: any) =>
    Object.values(definition.nodes).filter((node: any) => node.region !== undefined)
      .map((node: any) => [node.type, node.region] as const)))
  const localResolve = (type: string): NodeSchema | undefined => {
    const known = generated.get(type)
    if (known !== undefined) return known
    const body = type.startsWith('#') ? doc['graphs'][type.slice(1)] : undefined
    const schema = body ? deriveBoundarySchema(body, localResolve, maps.get(type)).schema : resolve(type)
    if (schema !== undefined && body) generated.set(type, schema)
    return schema
  }
  const controls = new Set([
    'StartLoop',
    'EndLoop',
    'LoopIteration',
    'LoopProgress',
    'LoopResult',
  ])
  const converted = new Map<
    string,
    { original: Mutable; defId: string; elements: ReadonlySet<string> }
  >()
  const incomingTo = (id: string): Mutable[] => [
    ...(Object.values(graph['links']) as Mutable[]).filter(
      (link) => endpointNode(link['to']) === id,
    ),
    ...(Object.values(graph['nets']) as Mutable[]).flatMap((net) =>
      net['sinks']
        .filter((sink: Mutable) => endpointNode(sink) === id)
        .map((sink: Mutable) => ({ from: net['source'], to: sink })),
    ),
  ]
  const sourceTypes = new Map<string, TypeExpr>()
  const resolving = new Set<string>()
  // Project upstream declarations without downstream scalar constraints erasing
  // open list constructors at generic inputs.
  const sourceType = (endpoint: Mutable): TypeExpr | undefined => {
    const traced = traceEndpoint(graph as GraphDef, endpoint as LinkEndpoint)
    if (traced.kind !== 'output') return undefined
    const key = `${traced.ref.node}/${traced.ref.port}`
    const cached = sourceTypes.get(key)
    if (cached) return cached
    const source = graph['nodes'][traced.ref.node] as Mutable | undefined
    const body = source?.['type']?.startsWith('#') ? doc['graphs'][source['type'].slice(1)] : undefined
    const schema = source && (body && source['region']
      ? deriveBoundarySchema(body, localResolve, source['region']).schema
      : localResolve(source['type']))
    if (!source || !schema || resolving.has(key)) return undefined
    resolving.add(key)
    const projectedInputs = incomingTo(traced.ref.node).flatMap((link) => {
      const type = sourceType(link['from'])
      return type ? [{ type, to: link['to'] }] : []
    })
    const solved = solveGraphTypes(
      {
        ...graph,
        nodes: { [traced.ref.node]: source },
        links: {},
        nets: {},
        reroutes: {},
      } as GraphDef,
      (type) => type === source['type'] ? schema : localResolve(type),
      { projectedInputs },
    )
    const type = solved.portTypeOf(
      traced.ref.node,
      'output',
      traced.ref.port,
    )
    resolving.delete(key)
    if (type) sourceTypes.set(key, type)
    return type
  }
  const flattened = new Set<string>()
  let changed = true
  while (changed) {
    changed = false
    for (const [id, node] of Object.entries(graph['nodes']) as [
      string,
      Mutable,
    ][]) {
      if (keptNodes.has(id)) continue
      // Create List consumes each execution list; the map joins iterations.
      const concat = localResolve('CreateList')
      const lists = concat && scopeRowsOf(concat.body).find((row) => row.kind === 'group' && row.id === 'inputs')
      const firstList = lists?.kind === 'group' && lists.value?.kind === 'input' ? memberKeyAt(lists.keys, 0) : undefined
      if (
        node['type'] === 'EndLoop' &&
        (node['mode'] === undefined || node['mode'] === 'active') &&
        !flattened.has(id) &&
        firstList !== undefined
      ) {
        const output = incomingTo(id).find(
          (link) => link['to']['port'] === 'output_value',
        )
        if (output && sourceType(output['from'])?.kind === 'list') {
          let defId = `loop-result-${id}`
          for (let suffix = 2; doc['graphs'][defId]; suffix++)
            defId = `loop-result-${id}-${suffix}`
          const body = {
            id: defId,
            name: 'Loop Result',
            nodes: {
              body: {
                id: 'body',
                type: concat!.type,
                values: {},
                dynamic: { inputs: { members: [firstList], seq: 1 } },
              },
            },
            links: {},
            nets: {},
            reroutes: {},
            nextOrdinal: 1,
            boundary: {
              body: [
                {
                  kind: 'input',
                  id: 'item',
                  binds: {
                    kind: 'port',
                    node: 'body',
                    port: `inputs.${firstList}`,
                  },
                },
                {
                  kind: 'output',
                  id: 'list',
                  binds: { kind: 'port', node: 'body', port: 'list' },
                },
              ],
            },
          } as unknown as GraphDef
          const region: RegionContract = {
            kind: 'repeat',
            elementPorts: ['item'],
            outputRoles: { list: { kind: 'flatten' } },
          }
          const derived = deriveBoundarySchema(body, localResolve, region)
          if (derived.schema) {
            let helperId = `loop_result_${id}`
            for (let suffix = 2; graph['nodes'][helperId]; suffix++)
              helperId = `loop_result_${id}_${suffix}`
            const replacement = { node: helperId, port: 'list' }
            for (const link of Object.values(graph['links']) as Mutable[])
              if (endpointNode(link['from']) === id) link['from'] = replacement
            for (const net of Object.values(graph['nets']) as Mutable[])
              if (endpointNode(net['source']) === id)
                net['source'] = replacement
            let ordinal = Number(graph['nextOrdinal']) || 1
            let linkId = `list_link_${ordinal++}`
            while (graph['links'][linkId]) linkId = `list_link_${ordinal++}`
            graph['links'][linkId] = {
              id: linkId,
              from: { node: id, port: 'outputs' },
              to: { node: helperId, port: 'item' },
            }
            graph['nextOrdinal'] = ordinal
            graph['nodes'][helperId] = {
              id: helperId,
              type: `#${defId}`,
              values: {},
              region,
            }
            doc['graphs'][defId] = body
            doc['view']['graphs'][defId] = {
              nodes: { body: { position: { x: 0, y: 0 } } },
            }
            const endPosition = doc['view']['graphs'][graphId]['nodes'][id]?.position
            doc['view']['graphs'][graphId]['nodes'][helperId] = {
              position: { x: endPosition?.x ?? 0, y: (endPosition?.y ?? 0) + 400 },
            }
            generated.set(derived.schema.type, derived.schema)
            flattened.add(id)
            sourceTypes.clear()
            changed = true
          }
        }
      }
      const previous = converted.get(id)
      const original = previous?.original ?? node
      if (
        (!previous && node['region']) ||
        original['virtual'] ||
        controls.has(original['type']) ||
        original['type'].startsWith('std.list.')
      )
        continue
      const schema = localResolve(original['type'])
      if (!schema || schema.mayExpandGraph) continue
      const elaborated = elaborateInterface(schema, original as NodeData)
      const inputs = elabInputsOf(elaborated).filter(
        (input) =>
          input.apiName !== undefined && input.origin.kind !== 'selector',
      )
      const sourceIsList = (endpoint: Mutable): boolean => {
        return sourceType(endpoint)?.kind === 'list'
      }
      const incoming = incomingTo(id)
      const elementInputs = new Set(
        incoming
          .filter((link) => {
            const key = link['to']['port']
            const input = inputs.find(
              (input) => input.address.port === key,
            )
            return (
              input !== undefined &&
              !input.spec.acceptsList &&
              cardinalityOf(input.spec.type) === 'scalar' &&
              sourceIsList(link['from'])
            )
          })
          .map((link) => link['to']['port'] as string),
      )
      if (elementInputs.size === 0) continue
      if (
        previous &&
        [...elementInputs].every((key) => previous.elements.has(key))
      )
        continue
      for (const key of previous?.elements ?? []) elementInputs.add(key)
      let defId = previous?.defId ?? `list-map-${id}`
      if (!previous)
        for (let suffix = 2; doc['graphs'][defId]; suffix++)
          defId = `list-map-${id}-${suffix}`
      const outputs = elabOutputsOf(elaborated).filter(
        (output) => output.wireable !== false,
      )
      const boundaryKeys = new Set(
        inputs.map((input) => input.address.port),
      )
      const outputKeys = new Map(
        outputs.map((output) => {
          const key = output.address.port
          let exposed = key
          while (boundaryKeys.has(exposed)) exposed = `output.${exposed}`
          boundaryKeys.add(exposed)
          return [key, exposed]
        }),
      )
      const body = {
        id: defId,
        name: schema.displayName,
        nodes: { body: { ...original, id: 'body' } },
        links: {},
        nets: {},
        reroutes: {},
        nextOrdinal: 1,
        boundary: { body: [
          ...inputs.map((input) => ({
            kind: 'input',
            id: input.address.port,
            binds: { kind: 'port', node: 'body', ...input.address },
            ...(input.spec.widget &&
            !elementInputs.has(input.address.port)
              ? { promoted: true }
              : {}),
          })),
          ...outputs.map((output) => ({
            kind: 'output',
            id: outputKeys.get(output.address.port)!,
            binds: { kind: 'port', node: 'body', ...output.address },
          })),
        ] },
      } as unknown as GraphDef
      const listOutputs = outputs.filter((output) => output.spec.type.kind === 'list')
      const region: RegionContract = {
        kind: 'repeat',
        elementPorts: [...elementInputs],
        binding: 'broadcast',
        ...(listOutputs.length > 0 ? { outputRoles: Object.fromEntries(
          listOutputs.map((output) => [outputKeys.get(output.address.port)!, { kind: 'flatten' as const }]),
        ) } : {}),
      }
      const derived = deriveBoundarySchema(body, localResolve, region)
      if (!derived.schema) continue
      generated.set(derived.schema.type, derived.schema)
      doc['graphs'][defId] = body
      doc['view']['graphs'][defId] = {
        nodes: { body: { position: { x: 0, y: 0 } } },
      }
      graph['nodes'][id] = {
        id,
        type: `#${defId}`,
        values: Object.fromEntries(
          Object.entries(original['values']).filter(
            ([key]) => !elementInputs.has(key),
          ),
        ),
        region,
        ...(node['mode'] ? { mode: node['mode'] } : {}),
        ...(node['title'] ? { title: node['title'] } : {}),
      }
      if (!previous) {
        for (const link of Object.values(graph['links']) as Mutable[]) {
          for (const side of ['from', 'to'])
            if (endpointNode(link[side]) === id)
              link[side] = {
                node: id,
                port:
                  side === 'from'
                    ? outputKeys.get(link[side].port)!
                    : link[side].port,
              }
        }
        for (const net of Object.values(graph['nets']) as Mutable[]) {
          if (endpointNode(net['source']) === id)
            net['source'] = {
              node: id,
              port: outputKeys.get(net['source'].port)!,
            }
          net['sinks'] = net['sinks'].map((sink: Mutable) =>
            endpointNode(sink) === id
              ? {
                  node: id,
                  port: sink['port'],
                }
              : sink,
          )
        }
      }
      converted.set(id, { original, defId, elements: elementInputs })
      sourceTypes.clear()
      changed = true
    }
  }
}
