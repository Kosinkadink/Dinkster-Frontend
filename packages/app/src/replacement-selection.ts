import {
  type WidgetLooks,
  admittedInputType,
  allRowsOf,
  asLinkId,
  asNodeId,
  asPortId,
  asRerouteId,
  boundaryItems,
  buildGraphConnectivity,
  buildRerouteIndex,
  catalogTypesCompatible,
  canonicalJson,
  canonicalTypeIdOf,
  cardinalityOf,
  constructRowOf,
  constructShapeKey,
  checkProspectiveDefinitionDag,
  coreCommandRegistry,
  createTransactionBuilder,
  DEFAULT_ELAB_BUDGET,
  initialValuesOf,
  documentResolver,
  elaborateInterface,
  effectiveOccurrenceTopology,
  executeCommand,
  initialDynamicStateOf,
  isPortEndpoint,
  isWidgetTapRef,
  netSinkKey,
  occurrenceDynamicView,
  occurrenceKey,
  occurrenceTypeSolver,
  planOccurrenceLinkCommand,
  projectedParentTypes,
  resolveBoundaryRoute,
  resolveWidgetTap,
  scopeRowsOf,
  solveGraphTypes,
  subgraphDefIdOf,
  traceEndpoint,
  typesCompatible,
  type BoundaryBinding,
  type CommandInvocation,
  type DynamicPortState,
  type ElaboratedInput,
  type ElaboratedOutput,
  type EffectiveLinkIdentity,
  type GraphDef,
  type Json,
  type LinkEndpoint,
  type NodeSchema,
  type NodeBoundaryBinding,
  type OccurrenceRef,
  type PortRef,
  type SchemaResolver,
  type TypeExpr,
  type WidgetTapRef,
  type WorkflowDocument,
} from '@dinkster/core'
import { buildScene, defaultTokens, netDeliveryLinkId, sceneEndId, type Scene, type SceneLink, type SceneLinkEnd } from '@dinkster/canvas'

function replacementBoundaryWires(links: readonly SceneLink[], selection: ReadonlySet<string>): readonly SceneLink[] {
  const incoming = new Map<string, SceneLink[]>()
  const outgoing = new Map<string, SceneLink[]>()
  for (const wire of links) {
    for (const [end, map] of [
      [wire.to, incoming],
      [wire.from, outgoing],
    ] as const) {
      if (end.kind !== 'reroute') continue
      const adjacent = map.get(end.reroute) ?? []
      adjacent.push(wire)
      map.set(end.reroute, adjacent)
    }
  }
  const outside = (end: SceneLinkEnd, direction: 'from' | 'to', visited = new Set<string>()): boolean => {
    if (end.kind !== 'reroute') return !selection.has(sceneEndId(end))
    if (visited.has(end.reroute)) return true
    const adjacent = (direction === 'from' ? incoming : outgoing).get(end.reroute)
    if (adjacent === undefined) return true
    const next = new Set([...visited, end.reroute])
    return adjacent.some((wire) => outside(wire[direction], direction, next))
  }
  return links.filter((wire) => {
    const fromSelected = selection.has(sceneEndId(wire.from))
    const toSelected = selection.has(sceneEndId(wire.to))
    return fromSelected !== toSelected && (toSelected ? outside(wire.from, 'from') : outside(wire.to, 'to'))
  })
}

/** Only wires crossing the selection constrain its replacement, not its internal work. */
export function replacementSearchRequirements(
  scene: Pick<Scene, 'links'>,
  selection: ReadonlySet<string>,
): { readonly initialInputTypes: readonly string[]; readonly initialOutputTypes: readonly string[] } {
  const inputs = new Set<string>()
  const outputs = new Set<string>()
  for (const link of replacementBoundaryWires(scene.links, selection)) {
    const toSelected = selection.has(sceneEndId(link.to))
    const type = toSelected ? link.fromType : link.toType
    const id = type === undefined ? undefined : canonicalTypeIdOf(type)
    if (id !== undefined) (toSelected ? inputs : outputs).add(id)
  }
  return { initialInputTypes: [...inputs], initialOutputTypes: [...outputs] }
}

export interface ReplacementSlotMapping {
  readonly direction: 'input' | 'output'
  readonly node: string
  readonly port: string
  readonly target: string
  readonly wires: readonly SceneLink[]
}

interface ReplacementConstructMapping {
  readonly side: 'inputs' | 'outputs'
  readonly itemId: string
  readonly node: string
  readonly port: string
  readonly target: string
}

interface ReplacementRowLoss {
  readonly graphId?: string
  readonly side: 'inputs' | 'outputs'
  readonly itemId: string
  readonly label: string
}

/** Reconsider original deliveries on each pass so a leader can restore a port. */
function rematchRemoteChoices(before: GraphDef, initial: GraphDef, resolve: SchemaResolver, excluded: ReadonlySet<string>) {
  const originalConnectivity = buildGraphConnectivity(before)
  const originalIndex = buildRerouteIndex(initial)
  const producer = (from: LinkEndpoint): PortRef | undefined => {
    const traced = traceEndpoint(initial, from, originalIndex)
    return traced.kind === 'output' ? traced.ref : undefined
  }
  const original = Object.values(before.nodes).flatMap((node) => {
    const schema = resolve(node.type)
    return schema === undefined || excluded.has(node.id) ||
      !allRowsOf(schema.body).some((row) => row.kind === 'choice' || row.kind === 'typeChoice')
      ? [] : [{ node, schema }]
  })
  let graph = initial
  let ports = new Map<string, string | undefined>()
  const visited = new Set<string>()
  for (let pass = 0; pass < DEFAULT_ELAB_BUDGET.maxItems; pass++) {
    const key = canonicalJson([graph.links, graph.nets] as unknown as Json)
    if (visited.has(key)) return { graph, ports, stable: false }
    visited.add(key)
    const connectivity = buildGraphConnectivity(graph)
    const solved = solveGraphTypes(graph, resolve, { promoteGhosts: false })
    const mappings = new Map<string, string | undefined>()
    const address = (node: string, direction: string, port: string) => JSON.stringify([node, direction, port])
    const mappedPins = new Map<string, { before: ElaboratedInput | ElaboratedOutput; after: ElaboratedInput | ElaboratedOutput }>()
    const inputAt = (ref: PortRef): ElaboratedInput | undefined => {
      const node = graph.nodes[ref.node]
      const schema = node === undefined ? undefined : resolve(node.type)
      if (node === undefined || schema === undefined) return undefined
      const elaborated = elaborateInterface(schema, node, connectivity(node.id), { promoteGhosts: false })
      return elaborated.items.find((pin): pin is ElaboratedInput => pin.kind === 'input' && pin.address.port === ref.port)
    }
    const compatible = (from: TypeExpr, to: TypeExpr) => {
      const acceptance = resolve.typeAcceptance?.()
      return acceptance === undefined ? typesCompatible(from, to) : catalogTypesCompatible(from, to, acceptance) ?? typesCompatible(from, to)
    }
    for (const { node: originalNode, schema: originalSchema } of original) {
      const id = originalNode.id
      const node = graph.nodes[id]
      const schema = node === undefined ? undefined : resolve(node.type)
      if (schema === undefined || node === undefined) continue
      const previous = elaborateInterface(originalSchema, originalNode, originalConnectivity(id), { promoteGhosts: false })
      const next = elaborateInterface(schema, node, connectivity(node.id), { promoteGhosts: false })
      if (next.diagnostics.some((item) => item.severity === 'error')) return { graph, ports, stable: false }
      if (canonicalJson((previous.choices ?? {}) as unknown as Json) === canonicalJson((next.choices ?? {}) as unknown as Json)) continue
      for (const direction of ['input', 'output'] as const) {
        const pins = (items: typeof next.items) => items.filter((pin): pin is ElaboratedInput | ElaboratedOutput =>
          pin.kind === direction && pin.kept === undefined && pin.origin.kind !== 'selector' &&
          (pin.kind !== 'input' || (pin.spec.hidden !== true && pin.spec.socketless !== true)) &&
          (pin.kind !== 'output' || pin.wireable !== false))
        const oldPins = pins(previous.items).filter((pin) => {
          const port = pin.address.port
          return (
            Object.values(initial.links).some((wire) => {
            const end = direction === 'input' ? wire.to : wire.from
            return isPortEndpoint(end) && end.node === id && end.port === port
          }) || Object.values(initial.nets).some((net) => direction === 'output'
            ? net.source.node === id && net.source.port === port
            : net.sinks.some((sink) => sink.node === id && sink.port === port))
          )
        })
        const targets = pins(next.items)
        const options = oldPins.map((pin) =>
          targets
          .map((target, index) => ({ target, index }))
          .filter(({ target }) => {
              if (
                target.address.port === pin.address.port &&
                canonicalJson(target.spec.type as unknown as Json) === canonicalJson(pin.spec.type as unknown as Json)
              )
                return true
              const targetType = solved.portTypeOf(node.id, direction, target.address.port) ?? target.spec.type
              const accepts = (other: TypeExpr, acceptsList: boolean | string | undefined = false) => {
                const from = direction === 'input' ? other : targetType
                const to = direction === 'input'
              ? admittedInputType(targetType, target.kind === 'input' && target.spec.acceptsList, cardinalityOf(from))
              : admittedInputType(other, acceptsList, cardinalityOf(from))
                const acceptance = resolve.typeAcceptance?.()
                return acceptance === undefined
              ? typesCompatible(from, to)
              : (catalogTypesCompatible(from, to, acceptance) ?? typesCompatible(from, to))
              }
              const neighbors: boolean[] = []
              for (const wire of Object.values(initial.links)) {
                const from = producer(wire.from)
                const end = direction === 'input' ? wire.to : from
                if (end === undefined || !isPortEndpoint(end) || end.node !== id || end.port !== pin.address.port) continue
                const other = direction === 'input' ? from : wire.to
                if (other !== undefined && isPortEndpoint(other))
                  neighbors.push(accepts(
                    solved.portTypeOf(other.node, direction === 'input' ? 'output' : 'input', other.port) ?? pin.spec.type,
                    direction === 'output' && inputAt(other)?.spec.acceptsList,
                  ))
              }
              for (const net of Object.values(initial.nets)) {
                if (direction === 'output' && net.source.node === id && net.source.port === pin.address.port)
                  neighbors.push(...net.sinks.map((sink) => accepts(
                    solved.portTypeOf(sink.node, 'input', sink.port) ?? pin.spec.type, inputAt(sink)?.spec.acceptsList,
                  )))
                if (direction === 'input' && net.sinks.some((sink) => sink.node === id && sink.port === pin.address.port))
                  neighbors.push(accepts(solved.portTypeOf(net.source.node, 'output', net.source.port) ?? pin.spec.type))
              }
              return neighbors.length === 0 ? accepts(pin.spec.type) : direction === 'output' ? neighbors.some(Boolean) : neighbors.every(Boolean)
            })
            .sort((a, b) => Number(b.target.spec.id === pin.spec.id) - Number(a.target.spec.id === pin.spec.id)),
        )
        const assigned = new Map<number, number>()
        const match = (index: number, seen: Set<number>): boolean => {
          const available = options[index]!.find(({ index: target }) => !seen.has(target) && !assigned.has(target))
          if (available !== undefined) {
            assigned.set(available.index, index)
            return true
          }
          for (const { index: target } of options[index]!) {
            if (seen.has(target)) continue
            seen.add(target)
            const owner = assigned.get(target)
            if (owner === undefined || match(owner, seen)) {
              assigned.set(target, index)
              return true
            }
          }
          return false
        }
        // Reserve exact names before filling spare accepting slots.
        for (const [index, pin] of oldPins.entries()) {
          const exact = options[index]!.find(({ target }) => target.address.port === pin.address.port)
          if (exact !== undefined && !assigned.has(exact.index)) assigned.set(exact.index, index)
        }
        for (let index = 0; index < oldPins.length; index++)
          if (![...assigned.values()].includes(index)) match(index, new Set())
        for (const [index, pin] of oldPins.entries()) {
          const target = [...assigned].find(([, owner]) => owner === index)?.[0]
          mappings.set(address(id, direction, pin.address.port), target === undefined ? undefined : targets[target]!.address.port)
          if (target !== undefined) mappedPins.set(address(id, direction, pin.address.port), { before: pin, after: targets[target]! })
        }
      }
    }
    const endpoint = (end: LinkEndpoint, direction: 'input' | 'output'): LinkEndpoint | undefined => {
      if (!isPortEndpoint(end)) return end
      const key = address(end.node, direction, end.port)
      if (!mappings.has(key)) return end
      const port = mappings.get(key)
      return port === undefined ? undefined : { ...end, port: asPortId(port) }
    }
    const retainsDelivery = (from: LinkEndpoint, to: LinkEndpoint): boolean => {
      const source = producer(from)
      if (source === undefined || !isPortEndpoint(to)) return true
      const pin = mappedPins.get(address(source.node, 'output', source.port))
      if (pin === undefined || (pin.before.address.port === pin.after.address.port &&
        canonicalJson(pin.before.spec.type as unknown as Json) === canonicalJson(pin.after.spec.type as unknown as Json))) return true
      const sink = endpoint(to, 'input')
      if (sink === undefined || !isPortEndpoint(sink)) return false
      const fromType = solved.portTypeOf(source.node, 'output', pin.after.address.port) ?? pin.after.spec.type
      const target = inputAt(sink)
      const toType = solved.portTypeOf(sink.node, 'input', sink.port) ?? target?.spec.type
      return toType === undefined || compatible(fromType, admittedInputType(toType,
        target?.kind === 'input' && target.spec.acceptsList, cardinalityOf(fromType)))
    }
    graph = {
      ...initial,
      links: Object.fromEntries(Object.entries(initial.links).flatMap(([id, wire]) => {
        const from = endpoint(wire.from, 'output')
        const to = endpoint(wire.to, 'input')
        return from === undefined || to === undefined || !retainsDelivery(wire.from, wire.to) ? [] : [[id, { ...wire, from, to }]]
      })),
      nets: Object.fromEntries(Object.entries(initial.nets).flatMap(([id, net]) => {
        const source = endpoint(net.source, 'output')
        if (source === undefined || !isPortEndpoint(source)) return []
        const sinks = net.sinks.flatMap((sink) => {
          const to = endpoint(sink, 'input')
          return to !== undefined && isPortEndpoint(to) && retainsDelivery(net.source, sink) ? [to] : []
        })
        return [[id, { ...net, source, sinks }]]
      })),
    }
    ports = mappings
    if (canonicalJson([graph.links, graph.nets] as unknown as Json) === key) return { graph, ports, stable: true }
  }
  return { graph, ports, stable: false }
}

function materializeReplacementPin(
  dynamic: Record<string, DynamicPortState>,
  target: ElaboratedInput | ElaboratedOutput,
  stored: Readonly<Record<string, DynamicPortState>>,
): void {
  const frames = (target.ancestry ?? []).flatMap(({ construct, member }) => {
    const state = stored[construct]
    return state?.members?.includes(member) ? [{ construct, members: [member], seq: state.seq }] : []
  })
  for (const frame of [...frames, ...(target.materialize ?? [])]) {
    const state = dynamic[frame.construct] ?? {}
    const members = [...new Set([...(state.members ?? []), ...frame.members])]
    dynamic[frame.construct] = { ...state, members, seq: Math.max(state.seq ?? 0, frame.seq ?? 0) }
  }
}

function replacementConstructMappings(
  graph: GraphDef,
  selection: ReadonlySet<string>,
  schema: NodeSchema,
  resolve: (type: string) => NodeSchema | undefined,
): { mappings: readonly ReplacementConstructMapping[]; losses: readonly { side: 'inputs' | 'outputs'; itemId: string; label: string }[] } {
  const mappings: ReplacementConstructMapping[] = []
  const losses: { side: 'inputs' | 'outputs'; itemId: string; label: string }[] = []
  for (const side of ['inputs', 'outputs'] as const) {
    for (const item of boundaryItems(graph.boundary, side)) {
      for (const binding of [item.binds, ...(item.alsoBinds ?? [])]) {
        if (binding.kind !== 'construct' || !selection.has(binding.node)) continue
        const previous = resolve(graph.nodes[binding.node]!.type)
        const direction = side === 'inputs' ? 'input' : 'output'
        const before = previous && resolveBoundaryRoute(previous, binding, direction)
        const beforeRow = before?.ok ? constructRowOf(before.route) : undefined
        if (!before?.ok || beforeRow === undefined) continue
        const candidates = [
          binding.port,
          ...(!binding.port.includes('.')
            ? scopeRowsOf(schema.body).flatMap((row) =>
                row.kind === 'group' || row.kind === 'choice' || row.kind === 'typeChoice' || row.kind === 'described' ? [row.id] : [],
              )
            : []),
        ]
        const target = candidates.find((port) => {
          if (
            mappings.some(
              (mapping) => mapping.target === port || mapping.target.startsWith(`${port}.`) || port.startsWith(`${mapping.target}.`),
            )
          )
            return false
          const after = resolveBoundaryRoute(schema, { ...binding, port: port as typeof binding.port }, direction)
          const afterRow = after.ok ? constructRowOf(after.route) : undefined
          // Count formulas and bounds belong to the fresh node. Keep the
          // shared member shape; caller cleanup removes only vanished pins.
          const countedShape = (row: NonNullable<typeof beforeRow>) =>
            row.kind === 'group' && typeof row.grows === 'object'
              ? constructShapeKey({ ...row, grows: { count: '' }, minMembers: 0, maxMembers: 0 })
              : constructShapeKey(row)
          return (
            after.ok &&
            afterRow !== undefined &&
            countedShape(beforeRow) === countedShape(afterRow) &&
            canonicalJson(before.route.hops as unknown as Json) === canonicalJson(after.route.hops as unknown as Json)
          )
        })
        if (target !== undefined) mappings.push({ side, itemId: item.id, node: binding.node, port: binding.port, target })
      }
      if (
        item.binds.kind === 'construct' &&
        [item.binds, ...(item.alsoBinds ?? [])].every((binding) => 'node' in binding && selection.has(binding.node)) &&
        !mappings.some((mapping) => mapping.side === side && mapping.itemId === item.id)
      )
        losses.push({ side, itemId: item.id, label: item.displayName ?? item.id })
    }
  }
  return { mappings, losses }
}

/** Match the fresh node's real pins, keeping an old output's entire fan-out together. */
export function replacementSlotMappings(
  visibleScene: Pick<Scene, 'nodes' | 'links'>,
  selection: ReadonlySet<string>,
  schema: NodeSchema,
  graph: GraphDef,
  resolve: SchemaResolver,
  document: WorkflowDocument,
  looks: WidgetLooks,
): {
  readonly mappings: readonly ReplacementSlotMapping[]
  readonly losses: readonly SceneLink[]
  readonly dynamic: Readonly<Record<string, DynamicPortState>>
  readonly constructs: readonly ReplacementConstructMapping[]
  readonly rowLosses: readonly ReplacementRowLoss[]
  readonly callerUnbinds: readonly CommandInvocation[]
  readonly callerNets: readonly { readonly graphId: string; readonly netId: string }[]
  readonly remoteMappings?: readonly {
    readonly graphId: string
    readonly node: string
    readonly port: string
    readonly target: string
    readonly direction: 'input' | 'output'
  }[]
  readonly occurrenceMappings?: readonly {
    readonly owner: string
    readonly node: string;
    readonly port: string
    readonly target: string | null
    readonly direction: 'input' | 'output'
  }[]
  readonly callerLosses: readonly {
    readonly graphId: string
    readonly scene: Scene
    readonly wire: SceneLink
    readonly incoming: boolean
    readonly disconnect?: CommandInvocation
  }[]
  readonly stable: boolean
} {
  // The wire scenes below draw no rows, but a node's chosen look still decides its ports.
  const wiresOnly = Object.assign(() => undefined, { representations: looks })
  if (subgraphDefIdOf(schema.type) !== undefined) {
    const refs = new Map(
      Object.values(document.graphs).map((definition) => [
        definition.id as string,
        new Set(
          [
            ...Object.values(definition.nodes)
              .filter((node) => definition.id !== graph.id || !selection.has(node.id))
              .map((node) => node.type),
            ...(definition.id === graph.id ? [schema.type] : []),
          ].flatMap((type) => {
            const id = subgraphDefIdOf(type)
            return id === undefined ? [] : [id]
          }),
        ),
      ]),
    )
    if (!checkProspectiveDefinitionDag(refs).ok)
      return {
        mappings: [],
        losses: [],
        dynamic: {},
        constructs: [],
        rowLosses: [],
        callerUnbinds: [],
        callerNets: [],
        callerLosses: [],
        stable: false,
      }
  }
  const occurrenceWires: SceneLink[] = []
  const occurrenceGraphs: GraphDef[] = []
  const occurrenceOwners = new Map<GraphDef, OccurrenceRef>()
  const occurrenceInputs = new Map<GraphDef, ReturnType<typeof projectedParentTypes>['constraints']>()
  const occurrenceInputTargets: PortRef[] = []
  const unresolvedOccurrenceInputs: LinkEndpoint[] = []
  const occurrenceOutputs = new Map<
    GraphDef,
    readonly { readonly from: PortRef | WidgetTapRef; readonly to: LinkEndpoint; readonly id: string }[]
  >()
  const callerContexts = new Map<GraphDef, Pick<GraphDef, 'nodes' | 'links' | 'nets' | 'reroutes'>>()
  const callerBaselines = new Map<string, ReturnType<typeof solveGraphTypes>>()
  const callerMismatches = new Set<string>()
  const prospectiveCallers = new Map<
    string,
    { graphId: string; path: readonly string[]; baseline: ReturnType<ReturnType<typeof occurrenceTypeSolver>['solve']> }
  >()
  const consumerSchemas = new Map<string, NodeSchema>()
  const fixedConsumerType = (type: TypeExpr): boolean => {
    if (type.kind === 'concrete' || type.kind === 'union' || type.kind === 'wildcard') return true
    if (type.kind === 'record') return type.templateId === undefined && type.fields.every((field) => fixedConsumerType(field.type))
    if (type.kind === 'tuple') return type.elements.every(fixedConsumerType)
    if (type.kind === 'list' || type.kind === 'asset' || type.kind === 'stream') return fixedConsumerType(type.element)
    return false
  }
  const topologies = { ...document.occurrenceTopologies }
  const definitionPaths = new Map<string, readonly { rootGraph: string; path: readonly string[] }[]>([
    [document.root, [{ rootGraph: document.root, path: [] }]],
  ])
  const regionDefinitions = new Set<string>()
  const visit = (parent: GraphDef, path: readonly string[], ancestors: ReadonlySet<string>, rootGraph = document.root as string): void => {
    for (const node of Object.values(parent.nodes)) {
      const childId = subgraphDefIdOf(node.type)
      const child = childId === undefined ? undefined : document.graphs[childId]
      if (child === undefined || ancestors.has(child.id)) continue
      const owner = { instancePath: path.map(asNodeId), node: node.id }
      definitionPaths.set(child.id, [...(definitionPaths.get(child.id) ?? []), { rootGraph, path: [...path, node.id] }])
      if (node.region !== undefined || regionDefinitions.has(parent.id)) regionDefinitions.add(child.id)
      if (rootGraph === document.root && child.id === graph.id)
        topologies[occurrenceKey(owner)] ??= { owner, bodyGraph: child.id, nextOrdinal: 0, links: {} }
      visit(child, [...path, node.id], new Set([...ancestors, child.id]), rootGraph)
    }
  }
  visit(document.graphs[document.root]!, [], new Set([document.root]))
  const reachableDefinitions = Object.values(document.graphs).filter((definition) => definitionPaths.has(definition.id))
  let occurrenceStable = true
  let occurrenceSolvingStable = true
  let unresolvedProjectedOutputs = false
  for (const [key, topology] of Object.entries(topologies)) {
    if (topology.bodyGraph !== graph.id) continue
    const effective = effectiveOccurrenceTopology(document, documentResolver(document, resolve), topology.owner)
    if (effective === undefined) occurrenceSolvingStable = false
    if (effective !== undefined) {
      const view = occurrenceDynamicView(document, resolve, [...topology.owner.instancePath, topology.owner.node])
      occurrenceGraphs.push({
        ...graph,
        nodes: Object.fromEntries(
          Object.entries(graph.nodes).map(([id, node]) => [
            id,
            { ...node, values: view?.values.get(id) ?? node.values, ...(view?.dynamic.has(id) ? { dynamic: view.dynamic.get(id)! } : {}) },
          ]),
        ),
        links: Object.fromEntries(
          effective.links.map((link, index) => {
            const id = `replacement-trial-${index}`
            return [id, { id, from: link.from.endpoint, to: link.to.endpoint }]
          }),
        ) as GraphDef['links'],
        nets: {},
      })
      const source = occurrenceGraphs[occurrenceGraphs.length - 1]!
      occurrenceOwners.set(source, topology.owner)
      const outputs: { from: PortRef | WidgetTapRef; to: LinkEndpoint; id: string }[] = []
      const callerNodes: Record<string, GraphDef['nodes'][string]> = {}
      const callerLinks: Record<string, GraphDef['links'][string]> = {}
      const callerNets: Record<string, GraphDef['nets'][string]> = {}
      const callerReroutes: Record<string, GraphDef['reroutes'][string]> = {}
      for (const link of effective.projectedParentLinks) {
        // A new inner requirement can conflict with another consumer of an
        // outside variable. Its conflicted display type alone cannot carry
        // that failure back through the projected input.
        if (link.to.graphId === graph.id && link.from.graphId !== graph.id) {
          const key = JSON.stringify([link.from.graphId, link.from.instancePath])
          if (!prospectiveCallers.has(key)) prospectiveCallers.set(key, {
            graphId: link.from.graphId,
            path: link.from.instancePath,
            baseline: occurrenceTypeSolver(document, resolve).solve(link.from.graphId, link.from.instancePath),
          })
        }
        if (link.from.graphId !== graph.id || link.to.graphId === graph.id) continue
        if (regionDefinitions.has(graph.id)) {
          const key = JSON.stringify([link.to.graphId, link.to.instancePath])
          if (!prospectiveCallers.has(key)) prospectiveCallers.set(key, {
            graphId: link.to.graphId,
            path: link.to.instancePath,
            baseline: occurrenceTypeSolver(document, resolve).solve(link.to.graphId, link.to.instancePath),
          })
          continue
        }
        const caller = document.graphs[link.to.graphId]
        const to = isPortEndpoint(link.to.endpoint) ? link.to.endpoint : undefined
        const node = to === undefined ? undefined : caller?.nodes[to.node]
        const consumer = node === undefined ? undefined : resolve(node.type)
        const view = occurrenceDynamicView(document, resolve, link.to.instancePath)
        const pin =
          consumer === undefined || node === undefined || to === undefined
            ? undefined
            : elaborateInterface(consumer, {
                ...node,
                values: view.values.get(node.id) ?? node.values,
                dynamic: view.dynamic.get(node.id) ?? node.dynamic ?? {},
              }).items.find((item): item is ElaboratedInput => item.kind === 'input' && item.address.port === to.port)
        // Import ordinary root callers together: splitting a consumer per pin
        // would separate its shared variables and discard surviving constraints.
        if (
          caller?.id === document.root &&
          topology.owner.instancePath.length === 0 &&
          caller.nodes[topology.owner.node]?.region === undefined &&
          (isPortEndpoint(link.from.endpoint) || isWidgetTapRef(link.from.endpoint))
        ) {
          const entity = (end: LinkEndpoint) => JSON.stringify('node' in end ? ['node', end.node] : ['reroute', end.reroute])
          const owner = JSON.stringify(['node', topology.owner.node])
          const members = new Set([entity(link.to.endpoint)])
          const pending = [...members]
          for (let index = 0; index < pending.length; index++) {
            const connect = (a: LinkEndpoint, b: LinkEndpoint) => {
              const next = entity(b)
              if (entity(a) !== pending[index] || next === owner || members.has(next)) return
              members.add(next)
              pending.push(next)
            }
            for (const wire of Object.values(caller.links)) {
              connect(wire.from, wire.to)
              connect(wire.to, wire.from)
            }
            for (const net of Object.values(caller.nets))
              for (const sink of net.sinks) {
                connect(net.source, sink)
                connect(sink, net.source)
              }
          }
          const nodes = Object.values(caller.nodes).filter((node) => members.has(JSON.stringify(['node', node.id])))
          const reroutes = Object.values(caller.reroutes).filter((reroute) => members.has(JSON.stringify(['reroute', reroute.id])))
          const supported =
            nodes.length + reroutes.length === members.size &&
            nodes.every((node) => {
              const item = resolve(node.type)
              return item !== undefined && subgraphDefIdOf(node.type) === undefined && node.region === undefined && node.mode !== 'bypassed'
            }) &&
            Object.values(caller.links).every((wire) => {
              const touches = [wire.from, wire.to].some((end) => members.has(entity(end)))
              return (
                !touches ||
                ((isPortEndpoint(wire.from) || 'reroute' in wire.from) &&
                  (isPortEndpoint(wire.to) || 'reroute' in wire.to))
              )
            })
          if (supported) {
            const returnsToOwner = Object.values(caller.links).some(
              (wire) => members.has(entity(wire.from)) && entity(wire.to) === owner,
            ) || Object.values(caller.nets).some(
              (net) => members.has(entity(net.source)) && net.sinks.some((sink) => sink.node === topology.owner.node),
            )
            if (returnsToOwner) {
              // Projected inputs alone cannot validate the return leg after
              // a replacement changes the type flowing around the loop.
              const key = JSON.stringify([caller.id, []])
              prospectiveCallers.set(key, {
                graphId: caller.id,
                path: [],
                baseline: occurrenceTypeSolver(document, resolve).solve(caller.id, []),
              })
            }
            let original = callerBaselines.get(caller.id)
            if (original === undefined) {
              // Removing a feed can change a caller choice before the trial even starts.
              original = solveGraphTypes(caller, documentResolver(document, resolve), { promoteGhosts: false })
              callerBaselines.set(caller.id, original)
            }
            const idOf = (kind: 'node' | 'link' | 'net' | 'reroute', id: string) => {
              let mapped = JSON.stringify(['replacement-caller', caller.id, kind, id])
              while (
                graph.nodes[mapped] !== undefined ||
                graph.links[mapped] !== undefined ||
                graph.nets[mapped] !== undefined ||
                graph.reroutes[mapped] !== undefined
              )
                mapped += '-'
              return mapped
            }
            const port = (end: PortRef): PortRef => ({ ...end, node: asNodeId(idOf('node', end.node)) })
            const endpoint = (end: LinkEndpoint): LinkEndpoint =>
              'node' in end
                ? { ...end, node: asNodeId(idOf('node', end.node)) }
                : { ...end, reroute: asRerouteId(idOf('reroute', end.reroute)) }
            for (const node of nodes) callerNodes[idOf('node', node.id)] = { ...node, id: asNodeId(idOf('node', node.id)) }
            for (const reroute of reroutes)
              callerReroutes[idOf('reroute', reroute.id)] = { ...reroute, id: asRerouteId(idOf('reroute', reroute.id)) }
            for (const wire of Object.values(caller.links)) {
              if (!members.has(entity(wire.from)) || !members.has(entity(wire.to))) continue
              const id = idOf('link', wire.id)
              callerLinks[id] = { ...wire, id: id as typeof wire.id, from: endpoint(wire.from), to: endpoint(wire.to) }
              if (original.linkVerdicts.get(wire.id) === 'mismatch') callerMismatches.add(id)
            }
            for (const net of Object.values(caller.nets)) {
              if (!members.has(entity(net.source))) continue
              const id = idOf('net', net.id)
              callerNets[id] = {
                ...net,
                id: id as typeof net.id,
                source: port(net.source),
                sinks: net.sinks.filter((sink) => members.has(entity(sink))).map(port),
              }
              for (const [index, sink] of net.sinks.entries()) {
                if (original.netSinkVerdicts.get(netSinkKey(net.id, index)) !== 'mismatch') continue
                const mappedIndex = callerNets[id]!.sinks.findIndex(
                  (mapped) => mapped.node === port(sink).node && mapped.port === sink.port,
                )
                if (mappedIndex >= 0) callerMismatches.add(netSinkKey(id, mappedIndex))
              }
            }
            let id = `replacement-output-${outputs.length}`
            while (graph.links[id] !== undefined) id += '-'
            outputs.push({ from: link.from.endpoint, to: endpoint(link.to.endpoint), id })
            continue
          }
        }
        if (pin !== undefined && !fixedConsumerType(pin.spec.type)) occurrenceStable = false
        if (
          (!isPortEndpoint(link.from.endpoint) && !isWidgetTapRef(link.from.endpoint)) ||
          pin === undefined ||
          !fixedConsumerType(pin.spec.type) ||
          allRowsOf(consumer!.body).some((row) => row.kind === 'choice' || row.kind === 'typeChoice')
        ) {
          unresolvedProjectedOutputs = true
          continue
        }
        let id = `replacement-consumer-${consumerSchemas.size}`
        while (
          graph.nodes[id] !== undefined ||
          graph.links[id] !== undefined ||
          consumerSchemas.has(id) ||
          schema.type === id ||
          resolve(id) !== undefined
        )
          id += '-'
        // A fixed consumer contributes its actual admission contract without
        // importing caller-local variables or connections into this occurrence.
        consumerSchemas.set(id, {
          ...consumer!,
          type: id,
          body: [
            { kind: 'input', id: 'value', type: pin.spec.type, optional: false, ...(pin.spec.acceptsList ? { acceptsList: pin.spec.acceptsList } : {}) },
          ],
        })
        outputs.push({ from: link.from.endpoint, to: { node: asNodeId(id), port: asPortId('value') }, id })
      }
      occurrenceOutputs.set(source, outputs)
      callerContexts.set(source, { nodes: callerNodes, links: callerLinks, nets: callerNets, reroutes: callerReroutes })
      const projection = projectedParentTypes(document, resolve, effective, graph.id)
      occurrenceInputs.set(occurrenceGraphs[occurrenceGraphs.length - 1]!, projection.constraints)
      occurrenceInputTargets.push(...projection.constraints.map((constraint) => constraint.to))
      for (const link of effective.projectedParentLinks) {
        if (link.to.graphId !== graph.id) continue
        if (isPortEndpoint(link.to.endpoint)) occurrenceInputTargets.push(link.to.endpoint)
        if (!projection.types.has(link.identity)) unresolvedOccurrenceInputs.push(link.to.endpoint)
      }
    }
    const relevant = Object.values(topology.links).filter((link) =>
      [link.from, link.to].some((end) => end.kind === 'body' && 'node' in end.endpoint && selection.has(end.endpoint.node)),
    )
    if (relevant.length === 0) continue
    const localScene = buildScene({
      document,
      graphId: graph.id,
      resolve: documentResolver(document, resolve),
      tokens: defaultTokens,
      measure: (text) => text.length * 6,
      widgetMeasure: wiresOnly,
      occurrence: { owner: topology.owner, plannerAvailable: true },
    })
    if (
      relevant.some(
        (link) =>
          link.from.kind !== 'body' ||
          link.to.kind !== 'body' ||
          !isPortEndpoint(link.from.endpoint) ||
          !isPortEndpoint(link.to.endpoint) ||
          !localScene.links.some((wire) => wire.effectiveIdentity?.kind === 'occurrence' && wire.effectiveIdentity.linkId === link.id),
      )
    )
      occurrenceStable = false
    for (const wire of localScene.links) {
      if (wire.effectiveIdentity?.kind !== 'occurrence') continue
      const stored = topology.links[wire.effectiveIdentity.linkId]
      if (stored?.from.kind !== 'body' || stored.to.kind !== 'body') continue
      occurrenceWires.push({ ...wire, id: JSON.stringify(['occurrence', key, stored.id]) })
    }
  }
  const definitionWires = !Object.values(document.occurrenceTopologies ?? {}).some((topology) => topology.bodyGraph === graph.id)
    ? []
    : buildScene({
        document,
        graphId: graph.id,
        resolve: documentResolver(document, resolve),
        tokens: defaultTokens,
        measure: (text) => text.length * 6,
        widgetMeasure: wiresOnly,
      }).links.filter(
        (wire) =>
          (graph.links[wire.id] !== undefined || wire.netId !== undefined) && !visibleScene.links.some((visible) => visible.id === wire.id),
      )
  const scene = {
    ...visibleScene,
    links: [...visibleScene.links.filter((wire) => wire.effectiveIdentity?.kind !== 'occurrence'), ...definitionWires, ...occurrenceWires],
  }
  const values = initialValuesOf(schema) as Record<string, Json>
  const dynamic = { ...initialDynamicStateOf(schema) }
  const { mappings: constructs, losses: constructLosses } = replacementConstructMappings(graph, selection, schema, resolve)
  const constructPromotionStable = boundaryItems(graph.boundary, 'inputs').every((item) => {
    const primary = item.binds
    if (
      primary.kind !== 'construct' ||
      !selection.has(primary.node) ||
      constructs.some(
        (mapping) =>
          mapping.side === 'inputs' && mapping.itemId === item.id && mapping.node === primary.node && mapping.port === primary.port,
      )
    )
      return true
    const previous = resolve(graph.nodes[primary.node]!.type)
    const route = previous && resolveBoundaryRoute(previous, primary, 'input')
    const row = route?.ok ? constructRowOf(route.route) : undefined
    // Manually grown scalar groups aggregate free names and capacity across
    // all targets. Counted and structured groups can inherit primary state.
    if (row?.kind === 'group' && typeof row.grows === 'string' && row.value !== undefined) return true
    const survivor =
      item.alsoBinds?.flatMap((binding) =>
        binding.kind === 'construct' && !selection.has(binding.node) ? [{ node: binding.node, port: binding.port }] : [],
      )[0] ?? constructs.find((mapping) => mapping.side === 'inputs' && mapping.itemId === item.id)
    if (survivor === undefined) return true
    const inventory = (binding: { readonly node: string; readonly port: string }) =>
      Object.fromEntries(
        Object.entries(graph.nodes[binding.node]!.dynamic ?? {})
          .filter(([path]) => path === binding.port || path.startsWith(`${binding.port}.`))
          .map(([path, state]) => [path.slice(binding.port.length), state]),
      )
    if (canonicalJson(inventory(primary) as unknown as Json) === canonicalJson(inventory(survivor) as unknown as Json)) return true
    const primaryNode = graph.nodes[primary.node]!
    const survivorNode = graph.nodes[survivor.node]!
    if (
      row?.kind !== 'choice' ||
      row.leader !== undefined ||
      selection.has(survivor.node) ||
      primaryNode.type !== survivorNode.type ||
      primary.port !== survivor.port
    )
      return false
    const withoutPick = (node: typeof primaryNode) => ({
      values: node.values,
      dynamic: Object.fromEntries(
        Object.entries(node.dynamic ?? {}).map(([path, state]) => {
          if (path !== primary.port) return [path, state]
          const { selected: _selected, ...rest } = state
          return [path, rest]
        }),
      ),
    })
    // Promotion follows the survivor's default without pinning inherited
    // caller choices, which would change the survivor's effective state.
    // Forwarded inputs are checked in each stored use during cleanup.
    // Output constructs, region iterations and occurrence edits need their
    // own delivery cleanup rather than a definition-wide deletion.
    return (
      canonicalJson(withoutPick(primaryNode) as unknown as Json) === canonicalJson(withoutPick(survivorNode) as unknown as Json) &&
      reachableDefinitions.every((caller) =>
        Object.values(caller.nodes).every(
          (node) =>
            subgraphDefIdOf(node.type) !== graph.id ||
            row.options.some((option) => option.key === node.dynamic?.[item.id]?.selected) ||
            caller.id === document.root ||
            (boundaryItems(caller.boundary, 'outputs').length === 0 &&
              node.region === undefined &&
              !regionDefinitions.has(caller.id) &&
              Object.keys(document.occurrenceTopologies ?? {}).length === 0),
        ),
      )
    )
  })
  const rowLossesFor = (proposed: readonly ReplacementSlotMapping[]) => [
    ...constructLosses,
    ...(['inputs', 'outputs'] as const).flatMap((side) =>
      boundaryItems(graph.boundary, side).flatMap((item) => {
        if (item.binds.kind === 'construct') return []
        const survives = [item.binds, ...(item.alsoBinds ?? [])].some(
          (binding) =>
            !('node' in binding) ||
            !selection.has(binding.node) ||
            (binding.kind === 'construct'
              ? constructs.some((mapping) => mapping.side === side && mapping.itemId === item.id)
              : proposed.some(
                  (mapping) =>
                    mapping.direction === (side === 'inputs' ? 'input' : 'output') &&
                    mapping.node === binding.node &&
                    mapping.port === (binding.kind === 'widgetTap' ? binding.tap : binding.port),
                )),
        )
        return survives ? [] : [{ side, itemId: item.id, label: item.displayName ?? item.id }]
      }),
    ),
  ]
  const unresolvedInputsRemoved = (proposed: readonly ReplacementSlotMapping[]) => {
    const rows = rowLossesFor(proposed)
    return unresolvedOccurrenceInputs.every(
      (target) =>
        isPortEndpoint(target) &&
        selection.has(target.node) &&
        rows.some(
          (row) =>
            row.side === 'inputs' &&
            boundaryItems(graph.boundary, 'inputs').some(
              (item) =>
                item.id === row.itemId &&
                [item.binds, ...(item.alsoBinds ?? [])].some(
                  (binding) =>
                    (binding.kind === 'port' || binding.kind === 'construct') &&
                    binding.node === target.node &&
                    (binding.port === target.port || (binding.kind === 'construct' && target.port.startsWith(`${binding.port}.`))),
                ),
            ),
        ),
    )
  }
  const callerLossesFor = (
    rowLosses: typeof constructLosses,
    proposed: readonly ReplacementSlotMapping[],
    trialDynamic: Readonly<Record<string, DynamicPortState>>,
  ) => {
    const rows: ReplacementRowLoss[] = [...rowLosses]
    const ownsPort = (row: ReplacementRowLoss, port: string) =>
      port === row.itemId ||
      (boundaryItems(document.graphs[row.graphId ?? graph.id]!.boundary, row.side).find((item) => item.id === row.itemId)?.binds.kind ===
        'construct' &&
        port.startsWith(`${row.itemId}.`))
    const unbinds = new Map<string, { graphId: string; side: 'inputs' | 'outputs'; itemId: string; binding: NodeBoundaryBinding }>()
    const unbindKey = (graphId: string, side: string, itemId: string, binding: BoundaryBinding) =>
      JSON.stringify([graphId, side, itemId, binding])
    const affectedDefinitions = new Set([graph.id as string])
    for (let count = -1; count !== affectedDefinitions.size; ) {
      count = affectedDefinitions.size
      for (const caller of reachableDefinitions) {
        if (Object.values(caller.nodes).some((node) => affectedDefinitions.has(subgraphDefIdOf(node.type) ?? '')))
          affectedDefinitions.add(caller.id)
      }
    }
    const unbindCommands = (): CommandInvocation[] => [
      // Gather is represented by no override. Clear removed output roles
      // even in unused callers, since document invariants check every graph.
      ...rows.filter((row) => row.side === 'outputs').flatMap((row) =>
        Object.values(document.graphs).flatMap((caller) => Object.values(caller.nodes).flatMap((node): CommandInvocation[] => {
          if (subgraphDefIdOf(node.type) !== (row.graphId ?? graph.id)) return []
          const role = node.region?.outputRoles?.[row.itemId]
          if (role === undefined) return []
          return [{
            command: 'region.setOutputRole',
            params: { graphId: caller.id, nodeId: node.id, outputId: row.itemId, role: 'gather' },
          }]
        })),
      ),
      ...[...unbinds.values()].map(({ graphId, side, itemId, binding }) => ({
        command: 'boundary.unbind',
        params: {
          graphId,
          side,
          itemId,
          node: binding.node,
          ...(binding.kind === 'widgetTap' ? { tap: binding.tap } : { port: binding.port }),
        },
      })),
    ]
    const callerNets: { graphId: string; netId: string }[] = []
    const callerLosses: { graphId: string; scene: Scene; wire: SceneLink; incoming: boolean; disconnect?: CommandInvocation }[] = []
    let prospective: WorkflowDocument | undefined
    let prospectiveResolve: SchemaResolver | undefined
    const previousResolve = documentResolver(document, resolve)
    let occurrenceCleanupStable = true
    const losesAddress = (
      caller: GraphDef,
      node: GraphDef['nodes'][string],
      direction: 'input' | 'output',
      address: { port: string } | { tap: string },
      onMixed?: (owner: OccurrenceRef) => void,
    ) => {
      const hasAddress = (item: NodeSchema, source: WorkflowDocument, resolver: SchemaResolver, rootGraph: string, path: readonly string[]) => {
        const owner = source.graphs[caller.id]!
        const view = occurrenceDynamicView(source, resolver, path, rootGraph)
        const current = owner.nodes[node.id]!
        const effectiveNode = {
          ...current,
          values: view.values.get(node.id) ?? current.values,
          dynamic: view.dynamic.get(node.id) ?? current.dynamic ?? {},
        }
        const storedInputPorts = view.inputPorts.get(node.id) ?? []
        let inputPorts = storedInputPorts
        const connectivity = {
          ...buildGraphConnectivity(owner)(node.id),
          isInputConnected: (port: string) => inputPorts.includes(port),
          inputPorts: () => inputPorts,
        }
        // A vanished trigger cannot keep a dependent choice connected.
        // Reconsider the original deliveries so reactivating leaders still
        // restore ports, and refuse cycles instead of choosing one state.
        const visitedInputs = new Set<string>()
        for (let pass = 0; pass < DEFAULT_ELAB_BUDGET.maxItems; pass++) {
          const key = JSON.stringify(inputPorts)
          if (visitedInputs.has(key)) {
            occurrenceCleanupStable = false
            break
          }
          visitedInputs.add(key)
          const live = new Set(elaborateInterface(item, effectiveNode, connectivity, { promoteGhosts: false }).items
            .filter((pin) => pin.kind === 'input').map((pin) => pin.address.port))
          const next = storedInputPorts.filter((port) => live.has(port))
          if (JSON.stringify(next) === key) break
          inputPorts = next
          if (pass === DEFAULT_ELAB_BUDGET.maxItems - 1) occurrenceCleanupStable = false
        }
        return 'tap' in address
          ? resolveWidgetTap(item, effectiveNode, address.tap, connectivity).ok
          : elaborateInterface(item, effectiveNode, connectivity, { promoteGhosts: false }).items.some(
              (pin) => (pin.kind === 'input' || pin.kind === 'output') && pin.kind === direction && pin.address.port === address.port,
            )
      }
      const previous = previousResolve(node.type)
      if (previous === undefined) return false
      const next = prospectiveResolve!(node.type)
      if (next === undefined) return false
      const states = (definitionPaths.get(caller.id) ?? [{ rootGraph: caller.id, path: [] }]).map(({ rootGraph, path }) => ({
        rootGraph,
        path,
        previous: hasAddress(previous, document, previousResolve, rootGraph, path),
        next: hasAddress(next, prospective!, prospectiveResolve!, rootGraph, path),
      }))
      const loses = states.some((state) => state.previous && !state.next)
      // A stored delivery is shared by every use. Never remove it globally
      // when a surviving use still needs it.
      if (loses && states.some((state) => state.next)) {
        const lost = states.filter((state) => state.previous && !state.next)
        if (
          onMixed !== undefined && direction === 'input' && 'port' in address &&
          lost.every((state) => state.rootGraph === document.root && state.path.length > 0)
        ) {
          for (const { path } of lost) onMixed({ instancePath: path.slice(0, -1).map(asNodeId), node: asNodeId(path[path.length - 1]!) })
        } else occurrenceCleanupStable = false
      }
      return loses && !states.some((state) => state.next)
    }
    const losesEnd = (caller: GraphDef, end: SceneLinkEnd, direction: 'input' | 'output', onMixed?: (owner: OccurrenceRef) => void) => {
      if (end.kind !== 'port' && end.kind !== 'widgetTap') return false
      const side = end.kind === 'widgetTap' || direction === 'input' ? 'inputs' : 'outputs'
      return (
        rows.some(
          (row) =>
            row.side === side &&
            subgraphDefIdOf(caller.nodes[end.node]?.type ?? '') === (row.graphId ?? graph.id) &&
            ownsPort(row, end.kind === 'widgetTap' ? end.input : end.port),
        ) ||
        (affectedDefinitions.has(subgraphDefIdOf(caller.nodes[end.node]?.type ?? '') ?? '') &&
          losesAddress(
            caller,
            caller.nodes[end.node]!,
            end.kind === 'widgetTap' ? 'input' : direction,
            end.kind === 'widgetTap' ? { tap: end.input } : end,
            onMixed,
          ))
      )
    }
    const cleanupKey = () =>
      JSON.stringify([
        rows.map((row) => JSON.stringify([row.graphId ?? graph.id, row.side, row.itemId])).sort(),
        [...unbinds.keys()].sort(),
        callerNets.map((item) => JSON.stringify([item.graphId, item.netId])).sort(),
        callerLosses.map((item) => JSON.stringify([item.graphId, item.wire.id, item.incoming, item.disconnect?.params])).sort(),
      ])
    const visited = new Set<string>()
    let stable = false
    for (let pass = 0; pass < DEFAULT_ELAB_BUDGET.maxItems; pass++) {
      const before = cleanupKey()
      if (visited.has(before)) break
      visited.add(before)
      const invocation = replacementSelectionInvocation(
        graph,
        selection,
        schema,
        `n${graph.nextOrdinal}`,
        { x: 0, y: 0 },
        {
          mappings: proposed,
          dynamic: trialDynamic,
          constructs,
          rowLosses: rows,
          callerUnbinds: unbindCommands(),
          callerNets,
          callerLosses,
          losses: [],
          stable: true,
        },
      )!
      const tx = createTransactionBuilder(document)
      const registry = coreCommandRegistry()
      if (
        executeCommand(registry.get(invocation.command)!, document, invocation.params, tx, { kind: 'initial' }).some(
          (item) => item.severity === 'error',
        )
      )
        break
      prospective = tx.current
      occurrenceCleanupStable = true
      prospectiveResolve = documentResolver(
        prospective,
        Object.assign((type: string) => (type === schema.type ? schema : resolve(type)), resolve),
      )
      // Reconsider every original delivery against one immutable snapshot.
      // A leader may restore a port after another connection is removed.
      rows.splice(0, rows.length, ...rowLosses)
      unbinds.clear()
      callerNets.length = 0
      callerLosses.length = 0
      const disconnected = createTransactionBuilder(document)
      const invalidBindings: { graphId: string; side: 'inputs' | 'outputs'; itemId: string; binding: NodeBoundaryBinding }[] = []
      const mixedBindings: { graphId: string; itemId: string; binding: NodeBoundaryBinding; owner: OccurrenceRef }[] = []
      const pendingDisconnects: { graphId: string; scene: Scene; wire: SceneLink; owner: OccurrenceRef; link: EffectiveLinkIdentity }[] = []
      for (const caller of reachableDefinitions) {
        for (const side of ['inputs', 'outputs'] as const) {
          for (const item of boundaryItems(caller.boundary, side)) {
            for (const binding of [item.binds, ...(item.alsoBinds ?? [])]) {
              if ((binding.kind !== 'port' && binding.kind !== 'widgetTap') || unbinds.has(unbindKey(caller.id, side, item.id, binding)))
                continue
              const node = caller.nodes[binding.node]
              if (
                node !== undefined &&
                affectedDefinitions.has(subgraphDefIdOf(node.type) ?? '') &&
                losesAddress(
                  caller,
                  node,
                  side === 'inputs' ? 'input' : 'output',
                  binding.kind === 'widgetTap' ? { tap: binding.tap } : { port: binding.port },
                  (owner) => mixedBindings.push({ graphId: caller.id, itemId: item.id, binding, owner }),
                )
              )
                invalidBindings.push({ graphId: caller.id, side, itemId: item.id, binding })
            }
          }
        }
      }
      for (const { graphId, side, itemId, binding } of invalidBindings) {
        unbinds.set(unbindKey(graphId, side, itemId, binding), { graphId, side, itemId, binding })
        affectedDefinitions.add(graphId)
        const item = boundaryItems(document.graphs[graphId]!.boundary, side).find((item) => item.id === itemId)!
        if (
          [item.binds, ...(item.alsoBinds ?? [])].every((binding) => unbinds.has(unbindKey(graphId, side, itemId, binding))) &&
          !rows.some((row) => (row.graphId ?? graph.id) === graphId && row.side === side && row.itemId === itemId)
        )
          rows.push({ graphId, side, itemId, label: item.displayName ?? itemId })
      }
      for (let index = 0; index < rows.length; index++) {
        const lost = rows[index]!
        for (const caller of reachableDefinitions) {
          for (const side of ['inputs', 'outputs'] as const) {
            for (const item of boundaryItems(caller.boundary, side)) {
              const bindings = [item.binds, ...(item.alsoBinds ?? [])]
              for (const binding of bindings) {
                if (
                  binding.kind === 'unbound' ||
                  subgraphDefIdOf(caller.nodes[binding.node]?.type ?? '') !== (lost.graphId ?? graph.id) ||
                  !((binding.kind === 'widgetTap' && lost.side === 'inputs') || (binding.kind !== 'widgetTap' && lost.side === side)) ||
                  !ownsPort(lost, binding.kind === 'widgetTap' ? binding.tap : binding.port)
                )
                  continue
                unbinds.set(unbindKey(caller.id, side, item.id, binding), { graphId: caller.id, side, itemId: item.id, binding })
              }
              if (
                bindings.every((binding) => unbinds.has(unbindKey(caller.id, side, item.id, binding))) &&
                !rows.some((row) => (row.graphId ?? graph.id) === caller.id && row.side === side && row.itemId === item.id)
              )
                rows.push({ graphId: caller.id, side, itemId: item.id, label: item.displayName ?? item.id })
            }
          }
        }
      }
      for (const caller of reachableDefinitions) {
        const callers = new Set(
          Object.values(caller.nodes)
            .filter((node) => affectedDefinitions.has(subgraphDefIdOf(node.type) ?? ''))
            .map((node) => node.id as string),
        )
        if (callers.size === 0) continue
        for (const net of Object.values(caller.nets)) {
          if (
            (callers.has(net.source.node) && losesAddress(caller, caller.nodes[net.source.node]!, 'output', net.source)) ||
            rows.some(
              (row) =>
                row.side === 'outputs' &&
                subgraphDefIdOf(caller.nodes[net.source.node]?.type ?? '') === (row.graphId ?? graph.id) &&
                ownsPort(row, net.source.port),
            )
          )
            if (!callerNets.some((item) => item.graphId === caller.id && item.netId === net.id))
              callerNets.push({ graphId: caller.id, netId: net.id })
        }
        const callerScene = buildScene({
          document,
          graphId: caller.id,
          resolve: documentResolver(document, resolve),
          tokens: defaultTokens,
          measure: (text) => text.length * 6,
          widgetMeasure: wiresOnly,
        })
        const endOf = (end: LinkEndpoint): SceneLinkEnd =>
          'reroute' in end
            ? { kind: 'reroute', reroute: end.reroute }
            : isWidgetTapRef(end)
              ? { kind: 'widgetTap', node: end.node, input: end.tap }
              : { kind: 'port', node: end.node, port: end.port }
        const stored = [
          ...Object.values(caller.links),
          ...Object.values(caller.nets).flatMap((net) =>
            net.sinks.map((to, index) => ({ id: netDeliveryLinkId(net.id, index), netId: net.id, from: net.source, to })),
          ),
        ]
        for (const delivery of stored) {
          const wire: SceneLink = callerScene.links.find((wire) => wire.id === delivery.id) ?? {
            ...delivery,
            from: endOf(delivery.from),
            to: endOf(delivery.to),
            x1: 0,
            y1: 0,
            x2: 0,
            y2: 0,
          }
          const mixedOwners = new Map<string, OccurrenceRef>()
          const outgoing = losesEnd(caller, wire.from, 'output')
          const incoming = !outgoing && losesEnd(caller, wire.to, 'input', (owner) => mixedOwners.set(occurrenceKey(owner), owner))
          if (outgoing || incoming) {
            if (!callerLosses.some((item) => item.graphId === caller.id && item.wire.id === wire.id))
              callerLosses.push({ graphId: caller.id, scene: callerScene, wire, incoming: !outgoing })
          } else {
            for (const owner of mixedOwners.values()) {
              const link = wire.netId === undefined
                ? { kind: 'definition' as const, graphId: caller.id, linkId: caller.links[wire.id]!.id }
                : { kind: 'definitionNetSink' as const, graphId: caller.id, netId: caller.nets[wire.netId]!.id, to: delivery.to as PortRef }
              pendingDisconnects.push({ graphId: caller.id, scene: callerScene, wire, owner, link })
            }
          }
        }
        for (const { graphId, itemId, binding, owner } of mixedBindings) {
          if (graphId !== caller.id) continue
          const topology = effectiveOccurrenceTopology(document, previousResolve, owner)
          if (topology.diagnostics.some((item) => item.severity === 'error')) {
            occurrenceCleanupStable = false
            continue
          }
          for (const delivery of topology.projectedParentLinks) {
            if (delivery.identity.kind !== 'parentLeg') continue
            const leg = delivery.identity.route.at(-1)
            if (
              leg?.graph !== graphId || leg.boundaryId !== itemId ||
              canonicalJson(leg.binding as unknown as Json) !== canonicalJson(binding as unknown as Json)
            ) continue
            const wire = callerScene.links.find((wire) =>
              wire.from.kind === 'boundary' && wire.from.side === 'inputs' && wire.from.item === itemId &&
              ((wire.to.kind === 'port' && binding.kind === 'port' && wire.to.node === binding.node && wire.to.port === binding.port) ||
               (wire.to.kind === 'reroute' && wire.to.reroute === binding.viaReroute)),
            )
            if (wire === undefined) {
              occurrenceCleanupStable = false
              continue
            }
            pendingDisconnects.push({ graphId, scene: callerScene, wire, owner, link: delivery.identity })
          }
        }
        for (const { graphId, side, itemId, binding } of unbinds.values()) {
          if (graphId !== caller.id || rows.some((row) => row.graphId === graphId && row.side === side && row.itemId === itemId)) continue
          for (const wire of callerScene.links) {
            const boundary = side === 'inputs' ? wire.from : wire.to
            const local = side === 'inputs' ? wire.to : wire.from
            if (boundary.kind !== 'boundary' || boundary.side !== side || boundary.item !== itemId || !('node' in binding)) continue
            if (
              (local.kind === 'reroute' && 'viaReroute' in binding && local.reroute === binding.viaReroute) ||
              (local.kind === 'port' && local.node === binding.node && 'port' in binding && local.port === binding.port) ||
              (local.kind === 'widgetTap' && local.node === binding.node && binding.kind === 'widgetTap' && local.input === binding.tap)
            )
              if (!callerLosses.some((item) => item.graphId === graphId && item.wire.id === wire.id))
                callerLosses.push({ graphId, scene: callerScene, wire, incoming: side === 'inputs' })
          }
        }
      }
      // Remove dependent deliveries before their triggers, keeping every
      // intermediate occurrence topology valid.
      while (pendingDisconnects.length > 0) {
        const count = pendingDisconnects.length
        for (let index = 0; index < pendingDisconnects.length;) {
          const { graphId, scene, wire, owner, link } = pendingDisconnects[index]!
          const planned = planOccurrenceLinkCommand(disconnected.current, documentResolver(disconnected.current, resolve), {
            command: 'occurrence.link.disconnect', owner, bodyGraph: graphId, link,
          })
          if (planned === undefined) {
            index++
            continue
          }
          if (executeCommand(registry.get(planned.invocation.command)!, disconnected.current,
            planned.invocation.params, disconnected, { kind: 'initial' }).some((item) => item.severity === 'error')) {
            occurrenceCleanupStable = false
            break
          }
          callerLosses.push({ graphId, scene, wire, incoming: true, disconnect: planned.invocation })
          pendingDisconnects.splice(index, 1)
        }
        if (pendingDisconnects.length === count || !occurrenceCleanupStable) {
          occurrenceCleanupStable = false
          break
        }
      }
      if (cleanupKey() === before) {
        stable = occurrenceCleanupStable
        break
      }
    }
    // A state input must retain its feedback output; metadata cleanup alone
    // cannot remove that output without changing the feedback contract.
    if (rows.some((row) => row.side === 'outputs' && Object.values(document.graphs).some((caller) =>
      Object.values(caller.nodes).some((node) => subgraphDefIdOf(node.type) === (row.graphId ?? graph.id) &&
        node.region?.outputRoles?.[row.itemId]?.kind === 'state'),
    ))) stable = false
    return { rowLosses: rows, callerUnbinds: unbindCommands(), callerNets, callerLosses, stable }
  }
  for (const mapping of constructs) {
    for (const [path, state] of Object.entries(graph.nodes[mapping.node]!.dynamic ?? {})) {
      if (path === mapping.port || path.startsWith(`${mapping.port}.`)) {
        dynamic[mapping.target + path.slice(mapping.port.length)] = state
      } else if (mapping.port.startsWith(`${path}.`)) dynamic[path] = state
    }
  }
  const mappings: ReplacementSlotMapping[] = []
  const preservedDynamic = structuredClone(dynamic)
  let choicesKey: string | undefined
  const losses: SceneLink[] = []
  const connectedInputs = new Set<string>()
  const connectedOutputs = new Set<string>()
  const belongsToLostRow = (wire: SceneLink, rowLosses: typeof constructLosses) =>
    rowLosses.some((row) => {
      const end = row.side === 'inputs' ? wire.from : wire.to
      return (
        (end.kind === 'boundary' && end.side === row.side && end.item === row.itemId) ||
        [wire.effectiveIdentity, ...(wire.effectiveIdentities ?? [])].some(
          (identity) =>
            identity?.kind === 'parentLeg' && identity.route.some((leg) => leg.graph === graph.id && leg.boundaryId === row.itemId),
        )
      )
    })
  const wires = replacementBoundaryWires(scene.links, selection).filter((wire) => {
    if (belongsToLostRow(wire, constructLosses)) return false
    if (wire.boundary !== true) return true
    const boundary = wire.from.kind === 'boundary' ? wire.from : wire.to.kind === 'boundary' ? wire.to : undefined
    const local = wire.from.kind === 'boundary' ? wire.to : wire.from
    // Boundary noodles, including projected members, follow the construct
    // binding. Stored concrete member wires still need scalar matching.
    return (
      boundary === undefined ||
      local.kind !== 'port' ||
      !boundaryItems(graph.boundary, boundary.side).some(
        (item) =>
          item.id === boundary.item &&
          [item.binds, ...(item.alsoBinds ?? [])].some(
            (binding) =>
              binding.kind === 'construct' &&
              binding.node === local.node &&
              (binding.port === local.port || local.port.startsWith(`${binding.port}.`)),
          ),
      )
    )
  })
  const adjacent = new Map<string, Set<string>>()
  const connect = (a: string, b: string) => {
    adjacent.set(a, (adjacent.get(a) ?? new Set()).add(b))
    adjacent.set(b, (adjacent.get(b) ?? new Set()).add(a))
  }
  for (const source of [graph, ...occurrenceGraphs]) {
    for (const wire of Object.values(source.links)) {
      connect('node' in wire.from ? wire.from.node : `@${wire.from.reroute}`, 'node' in wire.to ? wire.to.node : `@${wire.to.reroute}`)
    }
    for (const output of occurrenceOutputs.get(source) ?? [])
      connect(output.from.node, 'node' in output.to ? output.to.node : `@${output.to.reroute}`)
    for (const wire of Object.values(callerContexts.get(source)?.links ?? {})) {
      connect('node' in wire.from ? wire.from.node : `@${wire.from.reroute}`, 'node' in wire.to ? wire.to.node : `@${wire.to.reroute}`)
    }
    for (const net of Object.values(callerContexts.get(source)?.nets ?? {})) {
      for (const sink of net.sinks) connect(net.source.node, sink.node)
    }
  }
  for (const wire of occurrenceWires) {
    if (wire.from.kind === 'boundary' || wire.to.kind === 'boundary') continue
    connect(
      wire.from.kind === 'reroute' ? `@${wire.from.reroute}` : wire.from.node,
      wire.to.kind === 'reroute' ? `@${wire.to.reroute}` : wire.to.node,
    )
  }
  for (const net of Object.values(graph.nets)) for (const sink of net.sinks) connect(net.source.node, sink.node)
  const affected = new Set(selection)
  const pending = [...selection]
  for (let index = 0; index < pending.length; index++) {
    for (const id of adjacent.get(pending[index]!) ?? []) {
      if (!affected.has(id)) {
        affected.add(id)
        pending.push(id)
      }
    }
  }
  const affectedSchemas = [
    schema,
    ...Object.values(graph.nodes)
      .filter((node) => affected.has(node.id) && !selection.has(node.id))
      .map((node) => resolve(node.type)),
    ...[...callerContexts.values()].flatMap((context) => Object.values(context.nodes).map((node) => resolve(node.type))),
  ]
  const typeDependent = affectedSchemas.some(
    (item) =>
      item !== undefined &&
      allRowsOf(item.body).some(
        (row) =>
          row.kind === 'choice' ||
          row.kind === 'typeChoice' ||
          ((row.kind === 'input' || row.kind === 'output') && row.type.kind !== 'wildcard' && canonicalTypeIdOf(row.type) === undefined),
      ),
  )
  const needsSolving =
    occurrenceInputTargets.length > 0 || [...occurrenceOutputs.values()].some((outputs) => outputs.length > 0) || typeDependent
  const mappedEndpoint = (
    end: PortRef,
    direction: 'input' | 'output',
    proposed: readonly ReplacementSlotMapping[],
    includeConstructs = true,
  ): PortRef | undefined => {
    if (!selection.has(end.node)) return end
    const match = proposed.find((item) => item.direction === direction && item.node === end.node && item.port === end.port)
    const construct =
      match === undefined && includeConstructs
        ? constructs.find(
            (item) =>
              item.side === (direction === 'input' ? 'inputs' : 'outputs') &&
              item.node === end.node &&
              end.port.startsWith(`${item.port}.`),
          )
        : undefined
    const target = match?.target ?? (construct === undefined ? undefined : construct.target + end.port.slice(construct.port.length))
    return target === undefined ? undefined : { node: asNodeId([...selection][0]!), port: asPortId(target) }
  }
  const trialGraph = (
    proposed: readonly ReplacementSlotMapping[],
    trialDynamic = dynamic,
    source = graph,
    includeConstructs = true,
  ): GraphDef => {
    const nodeId = asNodeId([...selection][0]!)
    return {
      ...source,
      nodes: {
        ...Object.fromEntries(Object.entries(source.nodes).filter(([id]) => affected.has(id) && !selection.has(id))),
        [nodeId]: { id: nodeId, type: schema.type, values, dynamic: trialDynamic },
        ...callerContexts.get(source)?.nodes,
        ...Object.fromEntries(
          (occurrenceOutputs.get(source) ?? []).flatMap(({ from, to }) =>
            affected.has(from.node) && isPortEndpoint(to) && consumerSchemas.has(to.node)
              ? [[to.node, { id: to.node, type: to.node, values: {} }]]
              : [],
          ),
        ),
      },
      links: Object.fromEntries([
        ...Object.entries(source.links).flatMap(([id, wire]) => {
          if (!affected.has('node' in wire.from ? wire.from.node : `@${wire.from.reroute}`)) return []
          if ('node' in wire.from && 'node' in wire.to && selection.has(wire.from.node) && selection.has(wire.to.node)) return []
          const from = isPortEndpoint(wire.from)
            ? mappedEndpoint(wire.from, 'output', proposed, false)
            : isWidgetTapRef(wire.from) && selection.has(wire.from.node)
              ? mappedEndpoint({ node: wire.from.node, port: wire.from.tap }, 'output', proposed, false)
              : wire.from
          const to = isPortEndpoint(wire.to) ? mappedEndpoint(wire.to, 'input', proposed, false) : wire.to
          return from === undefined || to === undefined ? [] : [[id, { ...wire, from, to }]]
        }),
        ...Object.entries(callerContexts.get(source)?.links ?? {}),
        ...(occurrenceOutputs.get(source) ?? []).flatMap(({ from, to, id }) => {
          if (!affected.has(from.node)) return []
          const mapped = isPortEndpoint(from)
            ? mappedEndpoint(from, 'output', proposed, includeConstructs)
            : selection.has(from.node)
              ? mappedEndpoint({ node: from.node, port: from.tap }, 'output', proposed, includeConstructs)
              : from
          return mapped === undefined ? [] : [[id, { id, from: mapped, to }]]
        }),
      ]),
      nets: {
        ...callerContexts.get(source)?.nets,
        ...Object.fromEntries(
          Object.entries(source.nets).flatMap(([id, net]) => {
            if (!affected.has(net.source.node)) return []
            const source = mappedEndpoint(net.source, 'output', proposed, false)
            if (source === undefined) return []
            const sinks = net.sinks.flatMap((sink) => {
              const to = mappedEndpoint(sink, 'input', proposed, false)
              return to === undefined ? [] : [to]
            })
            return [[id, { ...net, source, sinks }]]
          }),
        ),
      },
      reroutes: { ...source.reroutes, ...callerContexts.get(source)?.reroutes },
    }
  }
  const trialResolve: SchemaResolver = Object.assign(
    (type: string) => consumerSchemas.get(type) ?? (type === schema.type ? schema : resolve(type)),
    resolve,
  )
  const baselines = needsSolving
    ? [graph, ...occurrenceGraphs].map((source) => {
        // Replacement-retained construct deliveries can introduce conflicts;
        // they must not become pre-existing mismatch exemptions.
        const baselineGraph = trialGraph([], dynamic, source, false)
        const sourceDocument = { ...document, graphs: { ...document.graphs, [source.id]: source } }
        return {
          source,
          baselineGraph,
          baseline: solveGraphTypes(baselineGraph, trialResolve, { promoteGhosts: false }),
          boundaryTypes: wires.some((wire) => wire.boundary === true)
            ? buildScene({
                document: sourceDocument,
                graphId: source.id,
                resolve: documentResolver(sourceDocument, trialResolve),
                tokens: defaultTokens,
                measure: (text) => text.length * 6,
                widgetMeasure: wiresOnly,
              }).links
            : undefined,
        }
      })
    : []
  const solvableLinks = new Set([...Object.keys(graph.links), ...occurrenceWires.map((wire) => wire.id)])
  const solvableWire = (wire: SceneLink) =>
    solvableLinks.has(wire.id) ||
    (wire.netId !== undefined && graph.nets[wire.netId] !== undefined) ||
    (wire.boundary === true && projectsReplacementState && occurrenceSolvingStable)
  const targetPins = new Map<string, { target: ElaboratedInput | ElaboratedOutput; stored: Readonly<Record<string, DynamicPortState>> }>()
  const hasChoices = affectedSchemas.some(
    (item) => item !== undefined && allRowsOf(item.body).some((row) => row.kind === 'choice' || row.kind === 'typeChoice'),
  )
  const hasRemoteChoices = affectedSchemas
    .slice(1)
    .some((item) => item !== undefined && allRowsOf(item.body).some((row) => row.kind === 'choice' || row.kind === 'typeChoice'))
  const projectsReplacementState =
    occurrenceGraphs.length > 0 &&
    [...boundaryItems(graph.boundary, 'inputs'), ...boundaryItems(graph.boundary, 'outputs')].some((item) =>
      [item.binds, ...(item.alsoBinds ?? [])].some((binding) => 'node' in binding && selection.has(binding.node)),
    )
  const trialCommands = projectsReplacementState ? coreCommandRegistry() : undefined
  const remoteBaseline = (source: GraphDef): GraphDef => ({
    ...source,
    nodes: { ...source.nodes, ...callerContexts.get(source)?.nodes },
    links: {
      ...source.links,
      ...callerContexts.get(source)?.links,
      ...Object.fromEntries((occurrenceOutputs.get(source) ?? []).map(({ id, from, to }) => [id, { id: asLinkId(id), from, to }])),
    },
    nets: { ...source.nets, ...callerContexts.get(source)?.nets },
    reroutes: { ...source.reroutes, ...callerContexts.get(source)?.reroutes },
  })
  const acceptsMappings = (proposed: readonly ReplacementSlotMapping[]): boolean | undefined => {
    if (baselines.length === 0 || !proposed.every((item) => item.wires.every(solvableWire)) || !unresolvedInputsRemoved(proposed))
      return undefined
    const trialDynamic = structuredClone(preservedDynamic)
    for (const item of proposed) {
      const pin = targetPins.get(`${item.direction}:${item.target}`)
      if (pin !== undefined) materializeReplacementPin(trialDynamic, pin.target, pin.stored)
    }
    let prospective: WorkflowDocument | undefined
    const addedNode = `n${graph.nextOrdinal}`
    if (trialCommands !== undefined) {
      const rowLosses = rowLossesFor(proposed)
      const callerLosses = callerLossesFor(rowLosses, proposed, trialDynamic)
      if (!callerLosses.stable) return undefined
      const invocation = replacementSelectionInvocation(
        graph,
        selection,
        schema,
        addedNode,
        { x: 0, y: 0 },
        { mappings: proposed, dynamic: trialDynamic, constructs, ...callerLosses, losses: [], stable: true },
      )!
      const tx = createTransactionBuilder(document)
      if (
        executeCommand(trialCommands.get(invocation.command)!, document, invocation.params, tx, { kind: 'initial' }).some(
          (item) => item.severity === 'error',
        )
      )
        return undefined
      prospective = tx.current
    }
    // Region outputs transform before reaching a caller; feedback can also
    // constrain the replacement through its return leg. Check the actual
    // prospective caller, not only the imported consumer component.
    for (const caller of prospectiveCallers.values()) {
      if (prospective === undefined || caller.baseline === undefined) return undefined
      const solved = occurrenceTypeSolver(prospective, trialResolve).solve(caller.graphId, caller.path.map(asNodeId))
      if (solved === undefined) return undefined
      // Occurrence link indexes change when deliveries disappear. Match by
      // endpoints so unrelated existing errors neither block nor hide changes.
      const deliveries = (context: NonNullable<typeof caller.baseline>) => new Map([
        ...Object.values(context.graph.links).map((wire) =>
          [canonicalJson([wire.from, wire.to]), context.result.linkVerdicts.get(wire.id)] as const),
        ...Object.values(context.graph.nets).flatMap((net) => net.sinks.map((sink, index) =>
          [canonicalJson([net.source, sink]), context.result.netSinkVerdicts.get(netSinkKey(net.id, index))] as const)),
      ])
      const before = deliveries(caller.baseline)
      for (const [key, verdict] of deliveries(solved)) {
        if (verdict === 'mismatch' && before.get(key) !== 'mismatch') return false
        if (verdict === 'unknown' && before.get(key) !== 'unknown') return undefined
      }
    }
    for (const { source, baselineGraph, baseline, boundaryTypes } of baselines) {
      let trial = trialGraph(proposed, trialDynamic, source)
      const owner = occurrenceOwners.get(source)
      let projectedInputs = (occurrenceInputs.get(source) ?? []).flatMap((constraint) => {
        if (!affected.has(constraint.to.node)) return []
        const to = mappedEndpoint(constraint.to, 'input', proposed)
        return to === undefined ? [] : [{ ...constraint, to }]
      })
      if (prospective !== undefined && owner !== undefined) {
        const view = occurrenceDynamicView(prospective, trialResolve, [...owner.instancePath, owner.node])
        const replacementId = asNodeId([...selection][0]!)
        const topology = effectiveOccurrenceTopology(prospective, trialResolve, owner)
        if (topology === undefined) return undefined
        // Caller cleanup has already removed deliveries to vanished members.
        // Solve the retained projections, not the old construct's full list.
        projectedInputs = projectedParentTypes(prospective, trialResolve, topology, graph.id).constraints.flatMap((constraint) => {
          const to = constraint.to.node === addedNode ? { ...constraint.to, node: replacementId } : constraint.to
          return affected.has(to.node) ? [{ ...constraint, to }] : []
        })
        const projectedOutputIds = new Set((occurrenceOutputs.get(source) ?? []).map(({ id }) => id))
        const retainedOutputs = new Set(topology.projectedParentLinks.flatMap((link) =>
          link.from.graphId === graph.id && 'node' in link.from.endpoint && link.from.endpoint.node === addedNode
            ? ['port' in link.from.endpoint ? link.from.endpoint.port : link.from.endpoint.tap] : []))
        trial = {
          ...trial,
          links: Object.fromEntries(Object.entries(trial.links).filter(([id, wire]) =>
            !projectedOutputIds.has(id) || !isPortEndpoint(wire.from) || wire.from.node !== replacementId || retainedOutputs.has(wire.from.port))),
          nodes: Object.fromEntries(
            Object.entries(trial.nodes).map(([id, node]) => {
              if (consumerSchemas.has(node.type) || callerContexts.get(source)?.nodes[id] !== undefined) return [id, node]
              const actualId = id === replacementId ? addedNode : id
              const actual = prospective.graphs[graph.id]!.nodes[actualId]!
              return [
                id,
                {
                  ...node,
                  values: view.values.get(actualId) ?? actual.values,
                  dynamic: view.dynamic.get(actualId) ?? actual.dynamic ?? {},
                },
              ]
            }),
          ),
          boundary: {
            body: boundaryItems(prospective.graphs[graph.id]!.boundary, 'outputs').map((item) => ({
              ...item,
              kind: 'output' as const,
              binds: 'node' in item.binds && item.binds.node === addedNode ? { ...item.binds, node: replacementId } : item.binds,
            })),
          },
        }
      }
      if (hasRemoteChoices) {
        const rematched = rematchRemoteChoices(remoteBaseline(source), trial, trialResolve, selection)
        if (!rematched.stable) return undefined
        trial = rematched.graph
      }
      const baseConnectivity = buildGraphConnectivity(trial)
      if (
        Object.values(callerContexts.get(source)?.nodes ?? {}).some((node) => {
          const item = trialResolve(node.type)
          return (
            item !== undefined &&
            elaborateInterface(item, node, baseConnectivity(node.id), { promoteGhosts: false }).diagnostics.some(
              (diagnostic) => diagnostic.severity === 'error',
            )
          )
        })
      )
        return undefined
      const solved = solveGraphTypes(trial, trialResolve, {
        promoteGhosts: false,
        projectedInputs,
        connectivityOf: (node) => {
          const base = baseConnectivity(node)
          const ports = projectedInputs.filter((constraint) => constraint.to.node === node).map((constraint) => constraint.to.port)
          return {
            ...base,
            isInputConnected: (port) => ports.includes(asPortId(port)) || base.isInputConnected(port),
            inputPorts: () => [...new Set([...(base.inputPorts?.() ?? []), ...ports])],
          }
        },
      })
      // Projected deliveries have no stored link verdict to inspect below.
      if (
        projectedInputs.length > 0 &&
        solved.diagnostics.some((item) =>
          [
            'solve.linkMismatch',
            'solve.varConflict',
            'solve.listIntoScalar',
            'solve.scalarIntoList',
            'solve.tupleArity',
            'solve.recordMismatch',
          ].includes(item.code),
        )
      )
        return false
      // Dropping a trigger can deactivate a surviving remote choice port.
      // An unknown verdict alone does not distinguish that from an unresolved type.
      if (solved.diagnostics.some((diagnostic) => diagnostic.code === 'solve.portMissing')) return undefined
      // Boundary bindings are not solver edges, so their types need a separate check.
      for (const item of proposed) {
        if (!item.wires.some((wire) => wire.boundary === true)) continue
        const type = solved.portTypeOf(asNodeId([...selection][0]!), item.direction, item.target)
        if (type === undefined) continue
        const pin = targetPins.get(`${item.direction}:${item.target}`)?.target
        for (const wire of item.wires.filter((wire) => wire.boundary === true)) {
          const original = boundaryTypes?.find((candidate) => candidate.id === wire.id)
          const previousType = original?.fromType
          if (previousType === undefined) continue
          const from = item.direction === 'input' ? previousType : type
          const to =
            item.direction === 'input'
              ? admittedInputType(type, pin?.kind === 'input' && pin.spec.acceptsList, cardinalityOf(previousType))
              : previousType
          const acceptance = trialResolve.typeAcceptance?.()
          if (
            !(acceptance === undefined
              ? typesCompatible(from, to)
              : (catalogTypesCompatible(from, to, acceptance) ?? typesCompatible(from, to)))
          )
            return false
        }
      }
      if (
        !proposed
          .filter(
            (item) =>
              Object.values(source.links).some((wire) => {
                const end = item.direction === 'input' ? wire.to : wire.from
                return isPortEndpoint(end) && end.node === item.node && end.port === item.port
              }) ||
              item.wires.some(
                (wire) =>
                  (wire.netId !== undefined && source.nets[wire.netId] !== undefined) ||
                  (wire.boundary === true && prospective !== undefined && owner !== undefined),
              ),
          )
          .every((item) => solved.portTypeOf(asNodeId([...selection][0]!), item.direction, item.target) !== undefined)
      )
        return hasChoices ? undefined : false
      // A structural reroute leg has no verdict of its own. Check every
      // delivery, including surviving wires constrained through MatchType.
      if (
        !(
          [...solved.linkVerdicts].every(
            ([id, verdict]) =>
              verdict !== 'mismatch' ||
              (callerContexts.get(source)?.links[id] !== undefined
                ? callerMismatches.has(id)
                : baseline.linkVerdicts.get(id) === 'mismatch'),
          ) &&
          Object.values(trial.nets).every((net) =>
            net.sinks.every((sink, index) => {
              if (solved.netSinkVerdicts.get(netSinkKey(net.id, index)) !== 'mismatch') return true
              if (callerContexts.get(source)?.nets[net.id] !== undefined) return callerMismatches.has(netSinkKey(net.id, index))
              const beforeIndex = baselineGraph.nets[net.id]?.sinks.findIndex(
                (before) => before.node === sink.node && before.port === sink.port,
              )
              return (
                beforeIndex !== undefined &&
                beforeIndex >= 0 &&
                baseline.netSinkVerdicts.get(netSinkKey(net.id, beforeIndex)) === 'mismatch'
              )
            }),
          )
        )
      )
        return false
    }
    return true
  }
  const feeds = (wire: SceneLink, type: TypeExpr, visited = new Set<string>()): boolean => {
    const end = wire.to
    if (end.kind === 'reroute') {
      if (visited.has(end.reroute)) return false
      const next = new Set([...visited, end.reroute])
      const downstream = scene.links.filter((candidate) => candidate.from.kind === 'reroute' && candidate.from.reroute === end.reroute)
      if (downstream.length > 0) return downstream.every((candidate) => feeds(candidate, type, next))
    }
    if (selection.has(sceneEndId(end))) return true
    const consumer =
      end.kind === 'port'
        ? scene.nodes
            .find((node) => node.id === end.node)
            ?.elaborated?.items.find((item): item is ElaboratedInput => item.kind === 'input' && item.address.port === end.port)
        : undefined
    const remoteType = wire.toType ?? wire.fromType ?? { kind: 'wildcard' as const }
    return typesCompatible(type, admittedInputType(remoteType, consumer?.spec.acceptsList, cardinalityOf(type)))
  }
  const connectivityKey = () => canonicalJson([[...connectedInputs].sort(), [...connectedOutputs].sort(), dynamic as unknown as Json])
  const visited = new Set<string>()
  let stable = false
  for (let pass = 0; pass < DEFAULT_ELAB_BUDGET.maxItems; pass++) {
    const before = connectivityKey()
    if (visited.has(before)) break
    visited.add(before)
    mappings.length = 0
    losses.length = 0
    targetPins.clear()
    const matchedOptions: { mapping: ReplacementSlotMapping; targets: readonly (ElaboratedInput | ElaboratedOutput)[] }[] = []
    for (const direction of ['input', 'output'] as const) {
      const groups = new Map<string, { node: string; port: string; name: string; order: number; wires: SceneLink[] }>()
      for (const wire of wires) {
        const toSelected = selection.has(sceneEndId(wire.to))
        if (toSelected !== (direction === 'input')) continue
        const end = direction === 'input' ? wire.to : wire.from
        if (end.kind !== 'port' && end.kind !== 'widgetTap') continue
        const port = end.kind === 'port' ? end.port : end.input
        const nodeIndex = scene.nodes.findIndex((node) => node.id === end.node)
        const items = scene.nodes[nodeIndex]?.elaborated?.items ?? []
        const itemIndex = items.findIndex(
          (item) =>
            (item.kind === direction || (end.kind === 'widgetTap' && item.kind === 'input')) &&
            (item.kind === 'input' || item.kind === 'output') &&
            item.address.port === port,
        )
        const item = items[itemIndex]
        const name = item?.kind === 'input' || item?.kind === 'output' ? (item.spec.displayName ?? item.spec.id) : port
        const key = JSON.stringify([end.kind, end.node, port])
        let group = groups.get(key)
        if (group === undefined) {
          group = { node: end.node, port, name, order: nodeIndex, wires: [] }
          groups.set(key, group)
        }
        group.wires.push(wire)
      }
      const ordered = [...groups.values()].sort((a, b) => {
        if (a.order !== b.order) return a.order - b.order
        const items = scene.nodes[a.order]?.elaborated?.items ?? []
        const index = (port: string) =>
          items.findIndex((item) => (item.kind === 'input' || item.kind === 'output') && item.address.port === port)
        return index(a.port) - index(b.port)
      })
      const connectivity = {
        isInputConnected: (port: string) => connectedInputs.has(port),
        isOutputConnected: (port: string) => connectedOutputs.has(port),
      }
      let fresh = elaborateInterface(schema, { values, dynamic }, connectivity)
      const activeChoices = canonicalJson((fresh.choices ?? {}) as unknown as Json)
      if (choicesKey !== undefined && choicesKey !== activeChoices) {
        for (const path of Object.keys(dynamic)) delete dynamic[path]
        Object.assign(dynamic, structuredClone(preservedDynamic))
        fresh = elaborateInterface(schema, { values, dynamic }, connectivity)
      }
      choicesKey = canonicalJson((fresh.choices ?? {}) as unknown as Json)
      const targets = fresh.diagnostics.some((diagnostic) => diagnostic.severity === 'error')
        ? []
        : fresh.items.filter(
            (item): item is ElaboratedInput | ElaboratedOutput =>
              item.kind === direction &&
              item.origin.kind !== 'selector' &&
              item.kept === undefined &&
              (item.kind !== 'input' || (item.spec.hidden !== true && item.spec.socketless !== true)) &&
              (item.kind !== 'output' || item.wireable !== false),
          )
      const stored = structuredClone(dynamic)
      for (const target of targets)
        targetPins.set(`${direction}:${target.address.port}`, {
          target,
          stored,
        })
      const candidates = ordered.map((group) =>
        targets
          .map((target, index) => ({ target, index }))
          .filter(({ target }) => {
            const owner = constructs?.find(
              (mapping) => mapping.node === group.node && (group.port === mapping.port || group.port.startsWith(`${mapping.port}.`)),
            )
            if (owner !== undefined) return target.address.port === owner.target + group.port.slice(owner.port.length)
            return !constructs?.some(
              (mapping) => target.address.port === mapping.target || target.address.port.startsWith(`${mapping.target}.`),
            )
          })
          .filter(({ target }) => {
            if (
              (hasRemoteChoices ||
                (hasChoices && (target.origin.kind !== 'static' || canonicalTypeIdOf(target.spec.type) === undefined))) &&
              group.wires.every(solvableWire)
            )
              return true
            return (
              acceptsMappings([{ direction, node: group.node, port: group.port, target: target.address.port, wires: group.wires }]) ??
              group.wires.every((wire) => {
                const remoteType = (direction === 'input' ? wire.fromType : (wire.toType ?? wire.fromType)) ?? { kind: 'wildcard' as const }
                return target.kind === 'input'
                  ? typesCompatible(
                      remoteType,
                      admittedInputType(target.spec.type, target.spec.acceptsList, cardinalityOf(remoteType)),
                    )
                  : feeds(wire, target.spec.type)
              })
            )
          })
          .sort(
            (a, b) =>
              Number((b.target.spec.displayName ?? b.target.spec.id) === group.name) -
              Number((a.target.spec.displayName ?? a.target.spec.id) === group.name),
          )
          .map(({ index }) => index),
      )
      const owners = new Map<number, number>()
      // Prefer free pins before moving an earlier match. An augmenting path
      // avoids losing a wire just because a broad pin was claimed first.
      const assign = (source: number, visited: Set<number>): boolean => {
        for (const target of candidates[source]!) {
          if (!visited.has(target) && !owners.has(target)) {
            owners.set(target, source)
            return true
          }
        }
        for (const target of candidates[source]!) {
          if (visited.has(target)) continue
          visited.add(target)
          const owner = owners.get(target)!
          if (assign(owner, visited)) {
            owners.set(target, source)
            return true
          }
        }
        return false
      }
      for (const [source, group] of ordered.entries()) {
        const named = candidates[source]!.find(
          (index) => !owners.has(index) && (targets[index]!.spec.displayName ?? targets[index]!.spec.id) === group.name,
        )
        if (named !== undefined) owners.set(named, source)
      }
      for (let source = 0; source < ordered.length; source++) {
        if (![...owners.values()].includes(source)) assign(source, new Set())
      }
      const assigned = new Map([...owners].map(([target, source]) => [source, target]))
      const connected = direction === 'input' ? connectedInputs : connectedOutputs
      connected.clear()
      // Evaluate assigned groups before fallbacks can claim their pins.
      for (const [source, group] of [...ordered.entries()].sort(([a], [b]) => Number(assigned.has(b)) - Number(assigned.has(a)))) {
        const targetIndex = assigned.get(source)
        const available =
          targetIndex === undefined ? candidates[source]! : [targetIndex, ...candidates[source]!.filter((index) => index !== targetIndex)]
        const option = {
          mapping: { direction, node: group.node, port: group.port, target: '', wires: group.wires },
          targets: available.map((index) => targets[index]!),
        }
        let matched = false
        for (const index of available) {
          const target = targets[index]!
          if (connected.has(target.address.port)) continue
          const mapping = { direction, node: group.node, port: group.port, target: target.address.port, wires: group.wires }
          if (acceptsMappings([...mappings, mapping]) !== false) {
            mappings.push(mapping)
            connected.add(target.address.port)
            materializeReplacementPin(dynamic, target, stored)
            option.mapping = mapping
            matched = true
            break
          }
        }
        if (!matched && baselines.length > 0 && matchedOptions.length > 0) {
          // A shared type can make an earlier pin choice incompatible without
          // occupying the pin this wire needs. Reconsider both sides together.
          const options = [option, ...matchedOptions]
          const owners = new Map<string, number>()
          const fits = (source: number, visited: Set<string>): boolean =>
            options[source]!.targets.some((target) => {
              const key = `${options[source]!.mapping.direction}:${target.address.port}`
              if (visited.has(key)) return false
              visited.add(key)
              const owner = owners.get(key)
              if (owner !== undefined && !fits(owner, visited)) return false
              owners.set(key, source)
              return true
            })
          const repair = (index: number, proposed: readonly ReplacementSlotMapping[]): readonly ReplacementSlotMapping[] | undefined => {
            if (index === options.length) return acceptsMappings(proposed) === false ? undefined : proposed
            const next = options[index]!
            const tried = new Set<string>()
            for (const target of next.targets) {
              if (proposed.some((item) => item.direction === next.mapping.direction && item.target === target.address.port)) continue
              if (!hasChoices && (target.materialize?.length ?? 0) === 0) {
                const key = canonicalJson([
                  target.spec.type as unknown as Json,
                  target.kind === 'input' ? target.spec.acceptsList ?? false : false,
                  options.slice(index + 1).map((item) => item.targets.includes(target)),
                ])
                if (tried.has(key)) continue
                tried.add(key)
              }
              const mapping = { ...next.mapping, target: target.address.port }
              if (!hasChoices && acceptsMappings([...proposed, mapping]) === false) continue
              const result = repair(index + 1, [...proposed, mapping])
              if (result !== undefined) return result
            }
            return undefined
          }
          const repaired = options.every((_, index) => fits(index, new Set())) ? repair(0, []) : undefined
          if (repaired !== undefined) {
            mappings.splice(0, mappings.length, ...repaired)
            connectedInputs.clear()
            connectedOutputs.clear()
            for (const path of Object.keys(dynamic)) delete dynamic[path]
            Object.assign(dynamic, structuredClone(preservedDynamic))
            for (const mapping of mappings) {
              ;(mapping.direction === 'input' ? connectedInputs : connectedOutputs).add(mapping.target)
              const pin = targetPins.get(`${mapping.direction}:${mapping.target}`)!
              materializeReplacementPin(dynamic, pin.target, pin.stored)
            }
            matched = true
          }
        }
        if (matched) matchedOptions.push(option)
        if (!matched) losses.push(...group.wires)
      }
    }
    if (connectivityKey() === before) {
      const final = elaborateInterface(
        schema,
        { values, dynamic },
        { isInputConnected: (port: string) => connectedInputs.has(port), isOutputConnected: (port: string) => connectedOutputs.has(port) },
      )
      stable =
        !final.diagnostics.some((item) => item.severity === 'error') &&
        mappings.every((mapping) => final.items.some((item) => item.kind === mapping.direction && item.address.port === mapping.target)) &&
        (!needsSolving || acceptsMappings(mappings) === true)
      break
    }
  }
  const rowLosses = rowLossesFor(mappings)
  const callerLosses = callerLossesFor(rowLosses, mappings, dynamic)
  const remoteMappings: {
    graphId: string; node: string; port: string; target: string; direction: 'input' | 'output'
  }[] = []
  const occurrenceMappings: {
    owner: string
    node: string
    port: string
    target: string | null
    direction: 'input' | 'output'
  }[] = []
  if (stable && hasRemoteChoices) {
    const prospectiveTx = createTransactionBuilder(document)
    const invocation = replacementSelectionInvocation(
      graph,
      selection,
      schema,
      `n${graph.nextOrdinal}`,
      { x: 0, y: 0 },
      {
        mappings,
        dynamic,
        constructs,
        ...callerLosses,
        losses: [],
        stable: true,
      },
    )!
    if (
      executeCommand(coreCommandRegistry().get(invocation.command)!, document, invocation.params, prospectiveTx, { kind: 'initial' }).some(
        (item) => item.severity === 'error',
      )
    )
      stable = false
    for (const before of reachableDefinitions) {
      const initial = prospectiveTx.current.graphs[before.id]!
      const resolver = documentResolver(prospectiveTx.current, trialResolve)
      const remote = rematchRemoteChoices(before, initial, resolver, before.id === graph.id ? selection : new Set())
      const remoteScene = buildScene({
        document,
        graphId: before.id,
        resolve: documentResolver(document, resolve),
        tokens: defaultTokens,
        measure: (text) => text.length * 6,
        widgetMeasure: wiresOnly,
      })
      stable &&= remote.stable
      for (const [key, target] of remote.ports) {
        const [node, direction, port] = JSON.parse(key) as [string, 'input' | 'output', string]
        if (target !== undefined && target !== port) remoteMappings.push({ graphId: before.id, node, direction, port, target })
      }
      for (const [id, wire] of Object.entries(initial.links)) {
        const next = remote.graph.links[id]
        if (next === undefined) {
          const drawn = remoteScene.links.find((item) => item.id === id)
          if (drawn === undefined) stable = false
          else
            callerLosses.callerLosses.push({
              graphId: before.id,
              scene: remoteScene,
              wire: drawn,
              incoming: false,
            })
        }
      }
      for (const [id, net] of Object.entries(initial.nets)) {
        const next = remote.graph.nets[id]
        if (next === undefined) {
          callerLosses.callerNets.push({ graphId: before.id, netId: id })
          for (const wire of remoteScene.links.filter((wire) => wire.netId === id))
            callerLosses.callerLosses.push({
              graphId: before.id,
              scene: remoteScene,
              wire,
              incoming: false,
            })
        } else {
          for (const sink of net.sinks) {
            const target = next.sinks.find((candidate) => candidate.node === sink.node && candidate.port === sink.port)
            if (target !== undefined) continue
            const mapped = remote.ports.get(JSON.stringify([sink.node, 'input', sink.port]))
            if (mapped !== undefined && next.sinks.some((candidate) => candidate.node === sink.node && candidate.port === mapped)) continue
            const drawn = remoteScene.links.find(
              (wire) => wire.netId === id && wire.to.kind === 'port' &&
            wire.to.node === sink.node && wire.to.port === sink.port,
            )
            if (drawn === undefined) stable = false
            else
              callerLosses.callerLosses.push({
                graphId: before.id,
                scene: remoteScene,
                wire: drawn,
                incoming: true,
              })
          }
        }
      }
    }
    for (const source of occurrenceGraphs) {
      const owner = occurrenceOwners.get(source)!
      const initial = trialGraph(mappings, dynamic, source)
      const remote = rematchRemoteChoices(source, initial, trialResolve, selection)
      if (!remote.stable) stable = false
      const localScene = buildScene({
        document,
        graphId: graph.id,
        resolve: documentResolver(document, resolve),
        tokens: defaultTokens,
        measure: (text) => text.length * 6,
        widgetMeasure: wiresOnly,
        occurrence: { owner, plannerAvailable: true },
      })
      const effective = effectiveOccurrenceTopology(document, documentResolver(document, resolve), owner)
      for (const [key, target] of remote.ports) {
        const [node, direction, port] = JSON.parse(key) as [string, 'input' | 'output', string]
        if (target === port) continue
        const side = direction === 'input' ? 'to' : 'from'
        const deliveries = effective.links.filter((wire) => {
          const end = wire[side].endpoint
          return isPortEndpoint(end) && end.node === node && end.port === port
        })
        // A shared delivery needs the same replacement in every use.
        if (deliveries.some((wire) => wire.identity.kind !== 'occurrence')) {
          const rootTarget = rematchRemoteChoices(graph, trialGraph(mappings), trialResolve, selection).ports.get(key)
          if (rootTarget !== target) stable = false
        }
        if (!deliveries.some((wire) => wire.identity.kind === 'occurrence')) continue
        occurrenceMappings.push({
          owner: occurrenceKey(owner),
          node,
          port,
          target: target ?? null,
          direction,
        })
      }
      for (const [index, delivery] of effective.links.entries()) {
        const id = `replacement-trial-${index}`
        if (initial.links[id] === undefined || remote.graph.links[id] !== undefined) continue
        if (delivery.identity.kind !== 'occurrence') continue
        const drawn = localScene.links.find(
          (wire) => canonicalJson(wire.effectiveIdentity as unknown as Json) === canonicalJson(delivery.identity as unknown as Json),
        )
        const disconnect = planOccurrenceLinkCommand(document, documentResolver(document, resolve), {
          command: 'occurrence.link.disconnect',
          owner,
          bodyGraph: graph.id,
          link: delivery.identity,
        })?.invocation
        if (drawn === undefined || disconnect === undefined) stable = false
        else if (
          !callerLosses.callerLosses.some(
            (loss) => loss.disconnect !== undefined && canonicalJson(loss.disconnect.params) === canonicalJson(disconnect.params),
          )
        )
          callerLosses.callerLosses.push({
            graphId: graph.id,
            scene: localScene,
            wire: drawn,
            incoming: false,
            disconnect,
          })
      }
    }
  }
  return {
    mappings,
    losses: losses.filter((wire) => !belongsToLostRow(wire, rowLosses)),
    dynamic,
    constructs,
    ...callerLosses,
    remoteMappings,
    occurrenceMappings,
    stable:
      stable &&
      callerLosses.stable &&
      constructPromotionStable &&
      occurrenceStable &&
      (!needsSolving || occurrenceSolvingStable) &&
      unresolvedInputsRemoved(mappings) &&
      !unresolvedProjectedOutputs &&
      !occurrenceInputTargets.some(
        (target) =>
          selection.has(target.node) &&
          !mappings.some((mapping) => mapping.direction === 'input' && mapping.node === target.node && mapping.port === target.port) &&
          !boundaryItems(graph.boundary, 'inputs').some((item) =>
            [item.binds, ...(item.alsoBinds ?? [])].some(
              (binding) =>
                (binding.kind === 'port' || binding.kind === 'construct') &&
                binding.node === target.node &&
                (binding.port === target.port || (binding.kind === 'construct' && target.port.startsWith(`${binding.port}.`))),
            ),
          ),
      ),
  }
}

/** Rewire before deleting the old nodes so deletion only removes unmapped and internal wires. */
export function replacementSelectionInvocation(
  graph: GraphDef,
  selection: ReadonlySet<string>,
  schema: NodeSchema,
  nodeId: string,
  position: { readonly x: number; readonly y: number },
  plan: ReturnType<typeof replacementSlotMappings>,
  imports: readonly CommandInvocation[] = [],
): CommandInvocation | undefined {
  const graphId = graph.id
  if (!plan.stable) return undefined
  const invocations: CommandInvocation[] = [
    // Snapshot-backed occurrence commands run before the definition changes.
    ...plan.callerLosses.flatMap((loss) => (loss.disconnect === undefined ? [] : [loss.disconnect])),
    ...imports,
    {
      command: 'node.add',
      params: {
        graphId,
        type: schema.type,
        position,
        values: initialValuesOf(schema) as Record<string, Json>,
        dynamic: plan.dynamic as unknown as Json,
      },
    },
    ...plan.constructs.map(
      ({ side, itemId, node, port, target }): CommandInvocation => ({
        command:
          side === 'inputs' &&
          boundaryItems(graph.boundary, side).some(
            (item) => item.id === itemId && (item.binds.kind !== 'construct' || item.binds.node !== node || item.binds.port !== port),
          )
            ? 'boundary.addBinding'
            : 'boundary.setBinding',
        params: { graphId, side, itemId, node: nodeId, port: target, construct: true },
      }),
    ),
    ...plan.callerUnbinds,
  ]
  const removedCallerNets = new Set<string>()
  for (const { graphId, netId } of plan.callerNets) {
    removedCallerNets.add(`${graphId}:${netId}`)
    invocations.push({ command: 'net.remove', params: { graphId, netId } })
  }
  for (const { graphId: callerGraph, wire, incoming, disconnect } of plan.callerLosses) {
    if (disconnect !== undefined) continue
    if (wire.boundary) continue
    if (wire.netId !== undefined && removedCallerNets.has(`${callerGraph}:${wire.netId}`)) continue
    if (wire.netId === undefined)
      invocations.push({ command: 'graph.deleteItems', params: { graphId: callerGraph, linkIds: [wire.id] } })
    else if (incoming && wire.to.kind === 'port')
      invocations.push({ command: 'net.disconnectInput', params: { graphId: callerGraph, to: { node: wire.to.node, port: wire.to.port } } })
    else if (!removedCallerNets.has(`${callerGraph}:${wire.netId}`)) {
      removedCallerNets.add(`${callerGraph}:${wire.netId}`)
      invocations.push({ command: 'net.remove', params: { graphId: callerGraph, netId: wire.netId } })
    }
  }
  const rebound = new Set<string>()
  for (const mapping of plan.mappings) {
    const endpoint = { node: nodeId, port: mapping.target }
    const direct = mapping.wires.filter((wire) => wire.netId === undefined && wire.boundary !== true && graph.links[wire.id] !== undefined)
    if (mapping.direction === 'input') {
      for (const wire of direct) invocations.push({ command: 'link.rewire', params: { graphId, linkId: wire.id, to: endpoint } })
    } else if (direct.length > 0)
      invocations.push({ command: 'link.rewireSource', params: { graphId, linkIds: direct.map((wire) => wire.id), from: endpoint } })
    for (const netId of new Set(mapping.wires.flatMap((wire) => (wire.netId === undefined ? [] : [wire.netId])))) {
      invocations.push(
        mapping.direction === 'input'
          ? { command: 'net.connectInput', params: { graphId, netId, to: endpoint } }
          : { command: 'net.setSource', params: { graphId, netId, source: endpoint } },
      )
    }
    if (mapping.direction === 'input') {
      for (const item of boundaryItems(graph.boundary, 'inputs')) {
        const binding = [item.binds, ...(item.alsoBinds ?? [])].find(
          (binding) => binding.kind === 'port' && binding.node === mapping.node && binding.port === mapping.port,
        )
        if (binding?.kind !== 'port') continue
        invocations.push({
          command: 'boundary.addBinding',
          params: {
            graphId,
            itemId: item.id,
            ...endpoint,
            ...(binding.viaReroute === undefined ? {} : { viaReroute: binding.viaReroute }),
          },
        })
      }
    }
    for (const wire of mapping.wires.filter((wire) => mapping.direction === 'output' && wire.boundary === true)) {
      const boundary = wire.to
      if (boundary.kind !== 'boundary') continue
      const key = JSON.stringify([boundary.side, boundary.item, mapping.target])
      if (rebound.has(key)) continue
      rebound.add(key)
      invocations.push({ command: 'boundary.setBinding', params: { graphId, side: 'outputs', itemId: boundary.item, ...endpoint } })
    }
  }
  // Promote surviving fan-out bindings explicitly. Node deletion otherwise
  // removes the entire boundary item when its primary belongs to the selection.
  for (const item of boundaryItems(graph.boundary, 'inputs')) {
    for (const binding of [item.binds, ...(item.alsoBinds ?? [])]) {
      if ((binding.kind !== 'port' && binding.kind !== 'construct') || !selection.has(binding.node)) continue
      if (
        binding === item.binds &&
        binding.kind === 'construct' &&
        plan.constructs.some(
          (mapping) =>
            mapping.side === 'inputs' && mapping.itemId === item.id && mapping.node === binding.node && mapping.port === binding.port,
        )
      )
        continue
      invocations.push({
        command: 'boundary.unbind',
        params: { graphId, side: 'inputs', itemId: item.id, node: binding.node, port: binding.port },
      })
    }
  }
  for (const row of plan.rowLosses.filter((row) => row.side === 'outputs' && row.graphId === undefined)) {
    const item = boundaryItems(graph.boundary, 'outputs').find((item) => item.id === row.itemId)!
    const binding = item.binds
    if (binding.kind !== 'port' && binding.kind !== 'construct' && binding.kind !== 'widgetTap') continue
    invocations.push({
      command: 'boundary.unbind',
      params: {
        graphId,
        side: 'outputs',
        itemId: item.id,
        node: binding.node,
        ...(binding.kind === 'widgetTap' ? { tap: binding.tap } : { port: binding.port }),
      },
    })
  }
  invocations.push({
    command: 'node.remove',
    params: {
      graphId,
      nodeIds: [...selection],
      replacement: {
        nodeId,
        mappings: plan.mappings.map(({ node, port, target, direction }) => ({ node, port, target, direction })),
        remoteMappings: (plan.remoteMappings ?? []) as unknown as Json,
        occurrenceMappings: (plan.occurrenceMappings ?? []) as unknown as Json,
      },
    },
  })
  return { command: 'batch', params: { invocations } as unknown as Json }
}
