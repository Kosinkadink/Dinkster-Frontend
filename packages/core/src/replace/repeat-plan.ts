import { createTransactionBuilder } from '../commands/contract.js'
import { graphAllocator } from '../commands/alloc.js'
import { DYNAMIC_COMMANDS } from '../commands/dynamic-commands.js'
import { newBoundaryDisplayName } from '../commands/command-support.js'
import { documentNodeResolver, documentResolver } from '../compile/compile.js'
import { diag, type Diagnostic } from '../diagnostics.js'
import { boundaryOf, mapBoundaryItems, type BoundaryBinding, type BoundaryItem, type GraphDef, type Json, type LinkData, type NamedNetData, type NodeData, type OccurrenceLinkData, type OccurrenceTopology, type RegionContract, type WorkflowDocument } from '../format/document.js'
import { asGraphDefId, asLinkId, asNodeId, asPortId, isPortEndpoint, isRerouteRef, occurrenceKey, type LinkEndpoint, type NodeId, type OccurrenceRef, type PortRef } from '../ids.js'
import { checkDocument } from '../invariants.js'
import { primitiveForField, primitiveOf } from '../primitive.js'
import { rerouteInputTargets } from '../reroute.js'
import { defaultValuesOf, initialDynamicStateOf } from '../schema/body.js'
import { buildGraphConnectivity, DEFAULT_ELAB_BUDGET, elaborateInterface, elabInputsOf, elabOutputsOf, valueKeyOf } from '../schema/elaborate.js'
import { parseDinksterSchema } from '../schema/dinkster-wire.js'
import { inputsOf, outputsOf, type NodeSchema } from '../schema/model.js'
import { netSinkKey, solveGraphTypes } from '../schema/solve.js'
import { deriveBoundarySchema, type SchemaResolver } from '../schema/derive-boundary.js'
import type { LoopInput, LoopOutput, RepeatReplacementRule } from './import-model.js'
import { resolveRepeatRecipe, type RepeatValue } from './repeat-recipe.js'
import { findRepeatPairs, type RepeatPair } from './repeat-topology.js'

/** Nested pairs are one rewrite: an outer refusal must not leave its inner loop converted. */
export function convertRepeatPairs(
  document: WorkflowDocument,
  rules: readonly RepeatReplacementRule[],
  schemas: Iterable<NodeSchema>,
  resolve: SchemaResolver,
  layout?: (before: WorkflowDocument, after: WorkflowDocument, graphId: string, pair: RepeatPair) => WorkflowDocument,
  onlyNodes?: ReadonlySet<string>,
): { readonly document: WorkflowDocument; readonly diagnostics: readonly Diagnostic[]; readonly keptNodes: ReadonlyMap<string, ReadonlySet<string>> } {
  const available = [...schemas]
  const diagnostics: Diagnostic[] = []
  const keptNodes = new Map<string, Set<string>>()
  for (const graphId of Object.keys(document.graphs)) {
    const topology = findRepeatPairs(document.graphs[graphId]!, rules, documentResolver(document, resolve))
    const kept = new Set(topology.refusals.flatMap(refusal => refusal.nodes))
    keptNodes.set(graphId, kept)
    for (const refusal of topology.refusals) diagnostics.push(diag('warning', 'import', `import.repeat.${refusal.reason}`,
      'This loop cannot be matched safely. Its nodes and wires were kept.', {
        refs: refusal.nodes.map((nodeId) => ({ graphId, nodeId })),
      }))
    const units: { pairs: RepeatPair[]; nodes: Set<string> }[] = []
    for (const pair of topology.pairs) {
      const nodes = new Set([pair.open, pair.close, ...pair.nodes])
      const related = units.filter((unit) => [...nodes].some((id) => unit.nodes.has(id)))
      const merged = { pairs: [...related.flatMap((unit) => unit.pairs), pair],
        nodes: new Set([...related.flatMap((unit) => [...unit.nodes]), ...nodes]) }
      for (const unit of related) units.splice(units.indexOf(unit), 1)
      units.push(merged)
    }
    for (const unit of units) {
      if (onlyNodes !== undefined && unit.pairs.some((pair) =>
        !onlyNodes.has(JSON.stringify([graphId, pair.open])) || !onlyNodes.has(JSON.stringify([graphId, pair.close])))) continue
      let candidate = document
      const pending: Diagnostic[] = []
      let refused = false
      for (const original of unit.pairs) {
        const localResolve = documentResolver(candidate, resolve)
        const pair = findRepeatPairs(candidate.graphs[graphId]!, rules, localResolve).pairs
          .find((pair) => pair.open === original.open && pair.close === original.close)
        if (pair === undefined) {
          pending.push(diag('warning', 'import', 'import.repeat.changed',
            'This loop cannot be kept around the loops inside it. Its nodes and wires were kept.', {
              refs: [{ graphId, nodeId: original.open }, { graphId, nodeId: original.close }],
            }))
          refused = true
          break
        }
        const planned = planRepeatReplacement(candidate, graphId, pair, available, localResolve)
        pending.push(...planned.diagnostics)
        if (planned.document === undefined) { refused = true; break }
        candidate = layout?.(candidate, planned.document, graphId, pair) ?? planned.document
      }
      if (!refused) {
        const errors = checkDocument(candidate).filter((entry) => entry.severity === 'error')
        pending.push(...errors)
        refused = errors.length > 0
      }
      diagnostics.push(...pending.map((entry) => ({ ...entry,
        severity: entry.severity === 'error' ? 'warning' as const : entry.severity,
      })))
      if (!refused) document = candidate
      else for (const node of unit.nodes) kept.add(node)
    }
  }
  return { document, diagnostics, keptNodes }
}

/** Build on scratch records; publish one transaction only after every cut is accounted for. */
export function planRepeatReplacement(
  document: WorkflowDocument,
  graphId: string,
  pair: RepeatPair,
  schemas: Iterable<NodeSchema>,
  resolve: SchemaResolver,
): { readonly document?: WorkflowDocument; readonly diagnostics: readonly Diagnostic[] } {
  return planRepeatReplacementWithResults(document, graphId, pair, schemas, resolve, false)
}

function planRepeatReplacementWithResults(
  document: WorkflowDocument,
  graphId: string,
  pair: RepeatPair,
  schemas: Iterable<NodeSchema>,
  resolve: SchemaResolver,
  keepClosingResults: boolean,
): { readonly document?: WorkflowDocument; readonly diagnostics: readonly Diagnostic[] } {
  const resolved = resolveRepeatRecipe(document, graphId, pair, resolve, keepClosingResults)
  if (resolved.recipe === undefined) return { diagnostics: resolved.diagnostics }
  const recipe = resolved.recipe, branch = recipe.branch, repeat = branch.repeat
  const diagnostics = [...resolved.diagnostics]
  const fail = (code: string, message: string): void => {
    if (diagnostics.some((entry) => entry.code === `import.repeat.${code}` && entry.message === message)) return
    diagnostics.push(diag('error', 'import', `import.repeat.${code}`, message, {
      refs: [{ graphId, nodeId: pair.open }, { graphId, nodeId: pair.close }],
    }))
  }
  const graph = document.graphs[graphId]!
  const tx = createTransactionBuilder(document)
  const allocator = graphAllocator(tx, graphId, graph)
  const available = [...schemas]
  let bodyId = `repeat-${pair.close}`
  for (let suffix = 2; document.graphs[bodyId] !== undefined; suffix++) bodyId = `repeat-${pair.close}-${suffix}`
  const bodyNodes: Record<string, NodeData> = Object.fromEntries(pair.nodes.map((id) => [id, graph.nodes[id]!]))
  const parentNodes: Record<string, NodeData> = { ...graph.nodes }
  const inside = new Set(pair.nodes), routes = new Set(pair.reroutes)
  for (const id of [...pair.nodes, pair.open, pair.close]) delete parentNodes[id]
  const local = (endpoint: LinkEndpoint): boolean => isRerouteRef(endpoint) ? routes.has(endpoint.reroute) : inside.has(endpoint.node)
  const closed = (endpoint: LinkEndpoint): boolean => !isRerouteRef(endpoint) && (endpoint.node === pair.open || endpoint.node === pair.close)
  const port = (node: string, id: string): PortRef => ({ node: asNodeId(node), port: asPortId(id) })
  const inputs: BoundaryItem[] = [], outputs: BoundaryItem[] = []
  const values: Record<string, Json> = {}, controllers: Record<string, import('../format/document.js').ControllerMode> = {}
  const bodyLinks: Record<string, LinkData> = {}, parentLinks: Record<string, LinkData> = {}
  const indexLinks: Record<string, OccurrenceLinkData> = {}
  const bodyNets: Record<string, NamedNetData> = {}, parentNets: Record<string, NamedNetData> = {}
  const roles: Record<string, NonNullable<RegionContract['outputRoles']>[string]> = {}
  const current = new Map<string, PortRef>(), result = new Map<string, PortRef>()
  const helpers = new Map<string, string>()
  const parentBindings = new Map<string, BoundaryBinding[]>()
  const broadcast = new Map<string, string>()
  const ids = new Set([...(repeat.elements ?? []).map((row) => row.id), ...(repeat.state ?? []).map((row) => row.id), ...repeat.outputs.map((row) => row.id)])
  const freshPort = (preferred: string): string => {
    let id = preferred
    for (let suffix = 2; ids.has(id); suffix++) id = `${preferred}_${suffix}`
    ids.add(id)
    return id
  }
  const countPort = recipe.count !== undefined || repeat.until !== undefined ? freshPort('$times') : undefined
  const bind = (id: string, target: PortRef): void => {
    const index = inputs.findIndex((item) => item.id === id)
    const binding: BoundaryBinding = { kind: 'port', ...target }
    if (index < 0) inputs.push({ id, binds: binding,
      ...((repeat.elements ?? []).some((row) => row.id === id) ? {} : { promoted: true }) })
    else {
      const item = inputs[index]!
      const all = [item.binds, ...(item.alsoBinds ?? [])]
      if (!all.some((binding) => binding.kind === 'port' && binding.node === target.node && binding.port === target.port))
        inputs[index] = { ...item, alsoBinds: [...(item.alsoBinds ?? []), binding] }
    }
  }
  const addLink = (from: LinkEndpoint, to: LinkEndpoint, body: boolean, original?: LinkData): void => {
    const id = original?.id ?? asLinkId(allocator.mint('l'))
    if (isPortEndpoint(from) && from.node === '$region') {
      if (!body) { fail('index', 'The counter can only be used inside its loop. Its nodes were kept.'); return }
      indexLinks[id] = { id, from: { kind: 'body', endpoint: from }, to: { kind: 'body', endpoint: to },
        ...(original?.ext === undefined ? {} : { ext: original.ext }) }
    } else (body ? bodyLinks : parentLinks)[id] = { ...original, id, from, to }
  }
  const sourceKey = (endpoint: LinkEndpoint): string => JSON.stringify(endpoint)
  const incoming = (source: LinkEndpoint, target: PortRef, preferred = 'input'): PortRef => {
    const key = sourceKey(source)
    let id = broadcast.get(key)
    if (id === undefined) {
      id = freshPort(preferred)
      broadcast.set(key, id)
      addLink(source, port(pair.close, id), false)
    }
    bind(id, target)
    return port(pair.close, id)
  }
  const rewriteSource = (endpoint: LinkEndpoint): LinkEndpoint | undefined => {
    if (!closed(endpoint)) return endpoint
    if (!isPortEndpoint(endpoint)) {
      fail('fieldOutput', 'A loop field has a wire that cannot be kept. Its nodes were kept.')
      return undefined
    }
    const mapped = (endpoint.node === pair.open ? current : result).get(endpoint.port)
    if (mapped === undefined) fail('unmappedOutput', 'A loop output has a wire that the import rule does not keep. Its nodes were kept.')
    return mapped
  }
  const helperSource = (node: string, output: string): LinkEndpoint | undefined => {
    if (node === '$index') return port('$region', 'index')
    const id = helpers.get(node)
    if (id === undefined) { fail('helper', 'The loop rule needs a value node that is not available. Its nodes were kept.'); return undefined }
    return port(id, output)
  }
  const sourceOf = (value: RepeatValue): LinkEndpoint | undefined => value.kind === 'endpoint'
    ? rewriteSource(value.endpoint) : value.kind === 'helper' ? helperSource(value.node, value.output) : undefined
  const deliverSource = (source: LinkEndpoint, target: PortRef, body: boolean): void => {
    if (body && !local(source) && !(isPortEndpoint(source) && source.node === '$region')) incoming(source, target)
    else if (!body && (local(source) || isPortEndpoint(source) && source.node === '$region'))
      fail('escapingHelper', 'A value inside the loop is used outside without a leaving choice. Its nodes were kept.')
    else addLink(source, target, body)
  }
  const deliver = (value: RepeatValue, target: PortRef, body: boolean): void => {
    if (value.kind === 'unset') return
    if (value.kind === 'literal') {
      if (target.node === pair.close) {
        values[target.port] = value.value
        if (value.controller !== undefined) controllers[target.port] = value.controller
      } else {
        const nodes = body ? bodyNodes : parentNodes
        const node = nodes[target.node]!
        nodes[target.node] = { ...node, values: { ...node.values, [target.port]: value.value },
          ...(value.controller === undefined ? {} : { controllers: { ...node.controllers, [target.port]: value.controller } }) }
      }
      return
    }
    if (value.kind === 'boundary') {
      let binding: BoundaryBinding = { kind: 'port', ...target }
      if (body) {
        const id = freshPort('input')
        bind(id, target)
        binding = { kind: 'port', ...port(pair.close, id) }
      }
      parentBindings.set(value.input, [...(parentBindings.get(value.input) ?? []), binding])
      return
    }
    const source = sourceOf(value)
    if (source !== undefined) deliverSource(source, target, body)
  }
  const meanings = new Set<string>()
  for (const output of [...(repeat.elements ?? []).map((row) => row.current.output),
    ...(repeat.state ?? []).map((row) => row.current.output), ...(repeat.index ?? []).map((row) => row.output),
    ...(repeat.openOutputs ?? []).map((row) => row.target.output)]) {
    if (meanings.has(output)) fail('current', 'The loop rule gives this round\'s value more than one meaning. Its nodes were kept.')
    meanings.add(output)
  }
  if (diagnostics.some((entry) => entry.severity === 'error')) return { diagnostics }
  const resultMeanings = new Set<string>()
  for (const output of [...repeat.outputs.flatMap((row) => row.target === undefined ? [] : [row.target.output]),
    ...(repeat.closeOutputs ?? []).map((row) => row.target.output)]) {
    if (resultMeanings.has(output)) fail('result', 'The loop rule gives a result more than one leaving choice. Its nodes were kept.')
    resultMeanings.add(output)
  }
  if (diagnostics.some((entry) => entry.severity === 'error')) return { diagnostics }

  for (const [name, helper] of Object.entries(branch.nodes ?? {})) {
    if (!recipe.helpers.has(name)) continue
    const schema = resolve(helper.type)
    if (schema === undefined) { fail('helper', 'The loop needs a value node that is not installed. Its nodes were kept.'); continue }
    const id = allocator.mint('n')
    helpers.set(name, id)
    const node: NodeData = { id: asNodeId(id), type: helper.type,
      values: { ...defaultValuesOf(schema), ...helper.values } as Record<string, Json>, dynamic: initialDynamicStateOf(schema, helper.values) }
    if (helper.scope === 'body') { bodyNodes[id] = node; inside.add(id) }
    else parentNodes[id] = node
  }
  const openSchema = parseDinksterSchema(pair.rule.open, { body: pair.rule.openBody }).schema!
  const closeSchema = parseDinksterSchema(pair.rule.from, { body: pair.rule.sourceBody }).schema!
  const stateNames = new Map<string, string>()
  const stateOutputNames = new Map<string, string>()
  const opening = elabOutputsOf(elaborateInterface(openSchema, graph.nodes[pair.open]!, buildGraphConnectivity(graph)(asNodeId(pair.open))))
  for (const row of [...(repeat.elements ?? []), ...(repeat.state ?? [])]) {
    const output = outputsOf(openSchema).find((output) => output.id === row.current.output)
    if (output === undefined) { fail('current', 'The loop rule cannot read this round\'s value. Its nodes were kept.'); continue }
    const primitive = primitiveForField(available, { kind: 'input', id: row.id, type: output.type, optional: false })
    const shape = primitive === undefined ? undefined : primitiveOf(primitive)
    if (primitive === undefined || shape === undefined) { fail('relay', 'The loop needs a value node that is not installed. Its nodes were kept.'); continue }
    const id = allocator.mint('n')
    inside.add(id)
    bodyNodes[id] = { id: asNodeId(id), type: primitive.type, values: {} }
    bind(row.id, port(id, shape.value.id))
    current.set(row.current.output, port(id, shape.output.id))
    if ('next' in row && 'output' in row.next) {
      const field = opening.find((field) => field.address.port === row.current.output)
      stateNames.set(row.id, field?.ownLabel ?? field?.spec.displayName ?? row.current.output.replaceAll('_', ' ').toLowerCase())
    }
  }
  for (const row of repeat.index ?? []) {
    current.set(row.output, port('$region', 'index'))
  }
  for (const row of repeat.openOutputs ?? []) {
    const id = helpers.get(row.source.node)
    if (id !== undefined) current.set(row.target.output, port(id, row.source.output))
  }
  for (const row of repeat.outputs) if (row.target !== undefined) {
    result.set(row.target.output, port(pair.close, row.id))
  }
  for (const row of repeat.closeOutputs ?? []) {
    const id = helpers.get(row.source.node)
    if (id !== undefined) result.set(row.target.output, port(id, row.source.output))
  }
  for (const row of repeat.elements ?? []) deliver(recipe.elements.get(row.id)!, port(pair.close, row.id), false)
  for (const row of repeat.state ?? []) deliver(recipe.initial.get(row.id)!, port(pair.close, row.id), false)
  if (countPort !== undefined) {
    if (recipe.count !== undefined) deliver(recipe.count, port(pair.close, countPort), false)
    else values[countPort] = null
  }
  for (const [name, mapped] of recipe.helpers) {
    const id = helpers.get(name)
    if (id === undefined) continue
    for (const [input, value] of mapped) deliver(value, port(id, input), branch.nodes![name]!.scope === 'body')
  }
  const exportValue = (id: string, value: RepeatValue, original: LoopInput | LoopOutput): void => {
    let source = sourceOf(value)
    if (value.kind === 'literal' || value.kind === 'boundary' || source !== undefined && !local(source)) {
      const sourceNode = source !== undefined && isPortEndpoint(source) ? (bodyNodes[source.node] ?? parentNodes[source.node]) : undefined
      const sourceSchema = sourceNode === undefined ? undefined : resolve(sourceNode.type)
      const sourcePort = source !== undefined && isPortEndpoint(source) ? source.port : undefined
      const historicalType = 'input' in original ? inputsOf(closeSchema).find((row) => row.id === original.input)?.type : undefined
      const sourceType = historicalType ?? (source !== undefined && isPortEndpoint(source) && source.node === '$region'
        ? { kind: 'concrete' as const, name: 'INT' }
        : sourceSchema !== undefined && sourcePort !== undefined
          ? outputsOf(sourceSchema).find((row) => row.id === sourcePort)?.type
          : undefined)
      const primitive = primitiveForField(available, { kind: 'input', id, type: sourceType ?? { kind: 'wildcard' }, optional: false })
      const shape = primitive === undefined ? undefined : primitiveOf(primitive)
      if (primitive !== undefined && shape !== undefined) {
        const node = allocator.mint('n')
        bodyNodes[node] = { id: asNodeId(node), type: primitive.type, values: {} }
        inside.add(node)
        if (value.kind === 'literal' || value.kind === 'boundary') deliver(value, port(node, shape.value.id), true)
        else if (source !== undefined) deliverSource(source, port(node, shape.value.id), true)
        source = port(node, shape.output.id)
      }
    }
    if (source === undefined || !isPortEndpoint(source) || !local(source)) {
      fail('export', 'A loop result cannot be kept on its leaving pin. Its nodes were kept.')
      return
    }
    outputs.push({ id, binds: { kind: 'port', ...source } })
  }
  for (const row of repeat.outputs) {
    if (!recipe.outputs.has(row.id)) continue
    exportValue(row.id, recipe.outputs.get(row.id)!, row.source)
    if (row.id !== repeat.until)
      roles[row.id] = row.mode === 'state' ? { kind: 'state', statePort: row.statePort! } : { kind: row.mode }
  }
  for (const row of repeat.state ?? []) {
    const states = repeat.outputs.filter((output) => output.mode === 'state' && output.statePort === row.id)
    if (states.length > 1) fail('state', 'The loop rule gives a carried value more than one next value. Its nodes were kept.')
    const existing = states[0]
    if (existing !== undefined) {
      if (JSON.stringify(recipe.outputs.get(existing.id)) !== JSON.stringify(recipe.next.get(row.id)))
        fail('state', 'The loop rule gives two different next values for a carried value. Its nodes were kept.')
      const label = stateNames.get(row.id)
      if (label !== undefined) stateOutputNames.set(existing.id, label)
      continue
    }
    const id = freshPort(`${row.id}_next`)
    exportValue(id, recipe.next.get(row.id)!, row.next)
    roles[id] = { kind: 'state', statePort: row.id }
    const label = stateNames.get(row.id)
    if (label !== undefined) stateOutputNames.set(id, label)
  }
  for (const link of Object.values(graph.links)) {
    if (closed(link.to)) continue
    const source = rewriteSource(link.from)
    if (source === undefined) continue
    if (local(link.to)) {
      if (local(source) || isPortEndpoint(source) && source.node === '$region') addLink(source, link.to, true, link)
      else if (isPortEndpoint(link.to)) incoming(source, link.to)
      else fail('rerouteCut', 'A loop wire cannot be kept through its bend. Its nodes were kept.')
    } else if (local(source) || isPortEndpoint(source) && source.node === '$region')
      fail('escape', 'A value leaves the loop before its end. Its nodes were kept.')
    else addLink(source, link.to, false, link)
  }
  for (const net of Object.values(graph.nets)) {
    const source = rewriteSource(net.source)
    if (source === undefined || !isPortEndpoint(source)) { fail('net', 'A named loop wire cannot keep its source. Its nodes were kept.'); continue }
    const internal: PortRef[] = [], external: PortRef[] = []
    for (const target of net.sinks) {
      if (closed(target)) continue
      if (local(target)) {
        if (source.node === '$region') addLink(source, target, true)
        else if (local(source)) internal.push(target)
        else {
          const key = sourceKey(source)
          let id = broadcast.get(key)
          if (id === undefined) { id = freshPort('input'); broadcast.set(key, id); external.push(port(pair.close, id)) }
          bind(id, target)
        }
      } else external.push(target)
    }
    if ((local(source) || source.node === '$region') && external.length > 0)
      fail('escape', 'A value leaves the loop before its end. Its nodes were kept.')
    if (internal.length > 0) bodyNets[net.id] = { ...net, source, sinks: internal }
    if (external.length > 0) parentNets[net.id] = { ...net, source, sinks: external }
  }
  for (const link of branch.links ?? []) {
    if (link.to.node !== '$repeat' && !helpers.has(link.to.node)) continue
    const source = link.from.node === 'open' || link.from.node === 'close'
      ? rewriteSource(port(link.from.node === 'open' ? pair.open : pair.close, link.from.output))
      : link.from.node === '$repeat' ? port(pair.close, link.from.output) : helperSource(link.from.node, link.from.output)
    const targetId = link.to.node === '$repeat' ? pair.close : helpers.get(link.to.node)
    if (source !== undefined && targetId !== undefined)
      deliverSource(source, port(targetId, link.to.input), inside.has(targetId))
  }
  const boundary = graph.boundary === undefined ? undefined : mapBoundaryItems(graph.boundary, (item, side) => {
    if (side === 'outputs') {
      if (item.binds.kind === 'port') {
        const source = rewriteSource(item.binds)
        if (source !== undefined && isPortEndpoint(source) && !local(source) && source.node !== '$region')
          return { ...item, binds: { ...item.binds, ...source } }
      }
      if (item.binds.kind !== 'unbound' && (inside.has(item.binds.node) || closed(item.binds)))
        fail('boundaryOutput', 'A loop result is used outside before its end. Its nodes were kept.')
      return item
    }
    const mapped = [...(parentBindings.get(item.id) ?? [])]
    for (const binding of [item.binds, ...(item.alsoBinds ?? [])]) {
      if (binding.kind === 'unbound') { mapped.push(binding); continue }
      if (closed(binding)) continue
      if (!inside.has(binding.node)) { mapped.push(binding); continue }
      if (binding.kind !== 'port') { fail('boundaryInput', 'A loop input cannot be kept on its entering pin. Its nodes were kept.'); continue }
      const id = freshPort(item.id)
      bind(id, binding)
      mapped.push({ kind: 'port', ...port(pair.close, id) })
    }
    const { alsoBinds: _old, ...rest } = item
    return mapped.length === 0 ? undefined : { ...rest, binds: mapped[0]!, ...(mapped.length > 1 ? { alsoBinds: mapped.slice(1) } : {}) }
  })
  if (diagnostics.some((entry) => entry.severity === 'error')) return { diagnostics }
  parentNodes[pair.close] = { id: asNodeId(pair.close), type: `#${bodyId}`, title: 'Repeat', values,
    ext: { 'importer.comfyTranslation': { sourceClass: pair.rule.from, loopOpen: pair.rule.open } },
    ...(Object.keys(controllers).length === 0 ? {} : { controllers }),
    region: { kind: 'repeat', ...(countPort === undefined ? {} : { countPort }),
      ...(repeat.until === undefined ? {} : { untilOutput: repeat.until }),
      elementPorts: [...recipe.elements.keys()], statePorts: [...recipe.initial.keys()], outputRoles: roles } }
  const body: GraphDef = { id: asGraphDefId(bodyId), name: 'Repeat', nodes: bodyNodes, links: bodyLinks, nets: bodyNets,
    reroutes: Object.fromEntries(pair.reroutes.map((id) => [id, graph.reroutes[id]!])), boundary: boundaryOf(inputs, outputs), nextOrdinal: 0 }
  tx.set(['graphs', bodyId], body as unknown as Json)
  tx.set(['graphs', graphId], { ...graph, nodes: parentNodes, links: parentLinks, nets: parentNets,
    reroutes: Object.fromEntries(Object.entries(graph.reroutes).filter(([id]) => !routes.has(id))),
    ...(boundary === undefined ? {} : { boundary }) } as unknown as Json)
  allocator.commit()
  tx.set(['graphs', bodyId, 'nextOrdinal'], tx.current.graphs[graphId]!.nextOrdinal)
  const view = document.view.graphs[graphId] ?? { nodes: {} }
  tx.set(['view', 'graphs', graphId], { ...view,
    nodes: { ...Object.fromEntries(Object.entries(view.nodes).filter(([id]) => parentNodes[id] !== undefined)),
      [pair.close]: { position: { x: 0, y: 0 }, frame: { open: true } } },
    reroutes: Object.fromEntries(Object.entries(view.reroutes ?? {}).filter(([id]) => !routes.has(id))),
    ...(view.groupMembership === undefined ? {} : { groupMembership: { ...view.groupMembership,
      nodes: Object.fromEntries(Object.entries(view.groupMembership.nodes).filter(([id]) => parentNodes[id] !== undefined)),
      reroutes: Object.fromEntries(Object.entries(view.groupMembership.reroutes).filter(([id]) => !routes.has(id))),
    } }),
    collapsedNets: view.collapsedNets?.filter((id) => parentNets[id] !== undefined),
    guideNets: view.guideNets?.filter((id) => parentNets[id] !== undefined),
  } as unknown as Json)
  tx.set(['view', 'graphs', bodyId], {
    nodes: Object.fromEntries(Object.entries(view.nodes).filter(([id]) => bodyNodes[id] !== undefined)),
    reroutes: Object.fromEntries(Object.entries(view.reroutes ?? {}).filter(([id]) => routes.has(id))),
    collapsedNets: view.collapsedNets?.filter((id) => bodyNets[id] !== undefined),
    guideNets: view.guideNets?.filter((id) => bodyNets[id] !== undefined),
  } as unknown as Json)
  const rebaseOwner = (owner: OccurrenceRef): OccurrenceRef => {
    const path: NodeId[] = []
    let id: string = document.root
    for (const nodeId of [...owner.instancePath, owner.node]) {
      if (id === graphId && inside.has(nodeId)) path.push(asNodeId(pair.close))
      path.push(nodeId)
      id = document.graphs[id]?.nodes[nodeId]?.type.slice(1) ?? ''
    }
    return { instancePath: path.slice(0, -1), node: path.at(-1)! }
  }
  const topologies: Record<string, OccurrenceTopology> = {}
  for (const topology of Object.values(document.occurrenceTopologies ?? {})) {
    if (topology.bodyGraph === graphId) {
      fail('localWires', 'This loop has wires changed on a use of its subgraph. Its nodes were kept.')
      return { diagnostics }
    }
    const owner = rebaseOwner(topology.owner)
    topologies[occurrenceKey(owner)] = { ...topology, owner,
      links: Object.fromEntries(Object.entries(topology.links).map(([id, link]) => [id, { ...link,
        from: link.from.kind === 'boundary' ? { ...link.from, occurrence: rebaseOwner(link.from.occurrence) } : link.from,
        to: link.to.kind === 'boundary' ? { ...link.to, occurrence: rebaseOwner(link.to.occurrence) } : link.to,
      }])) }
  }
  if (Object.keys(indexLinks).length > 0) {
    const paths: NodeId[][] = []
    const visit = (id: string, path: NodeId[], parents: ReadonlySet<string>): void => {
      if (parents.has(id)) return
      if (id === graphId) paths.push(path)
      const next = new Set([...parents, id])
      for (const node of Object.values(document.graphs[id]?.nodes ?? {}))
        if (node.type.startsWith('#')) visit(node.type.slice(1), [...path, node.id], next)
    }
    visit(document.root, [], new Set())
    if (paths.length === 0) {
      fail('unusedDefinition', 'This loop is in a subgraph that has not been placed. Its nodes were kept.')
      return { diagnostics }
    }
    for (const path of paths) {
      const owner = { instancePath: path, node: asNodeId(pair.close) }
      topologies[occurrenceKey(owner)] = { owner, bodyGraph: asGraphDefId(bodyId), links: indexLinks,
        nextOrdinal: tx.current.graphs[graphId]!.nextOrdinal }
    }
  }
  if (Object.keys(topologies).length > 0) tx.set(['occurrenceTopologies'], topologies as unknown as Json)
  for (const [name, id] of helpers) {
    const helperGraph = inside.has(id) ? bodyId : graphId
    const requested = new Set(Object.keys(branch.nodes![name]!.inputs ?? {}))
    for (const item of inputs) for (const binding of [item.binds, ...(item.alsoBinds ?? [])])
      if (binding.kind === 'port' && binding.node === id) requested.add(binding.port)
    for (const link of Object.values(indexLinks))
      if (link.to.kind === 'body' && isPortEndpoint(link.to.endpoint) && link.to.endpoint.node === id)
        requested.add(link.to.endpoint.port)
    for (let pass = 0; pass < DEFAULT_ELAB_BUDGET.maxItems; pass++) {
      const definition = tx.current.graphs[helperGraph]!
      const node = definition.nodes[id]!
      const connectivity = buildGraphConnectivity(definition)(node.id)
      const elaborated = elaborateInterface(resolve(node.type)!, node, {
        ...connectivity,
        isInputConnected: (port) => requested.has(port) || connectivity.isInputConnected(port),
        inputPorts: () => [...new Set([...requested, ...(connectivity.inputPorts?.() ?? [])])],
      })
      const targets = [...elabInputsOf(elaborated).filter((row) => requested.has(row.address.port) ||
        Object.hasOwn(node.values, valueKeyOf(row)) || connectivity.isInputConnected(row.address.port)),
      ...elabOutputsOf(elaborated).filter((row) => connectivity.isOutputConnected(row.address.port))]
      const before = tx.current
      for (const target of targets) {
        const frames = target.materialize
        if (frames === undefined) continue
        diagnostics.push(...DYNAMIC_COMMANDS.find((command) => command.id === 'dynamic.materialize')!.run(tx.current,
          { graphId: helperGraph, nodeId: id, frames } as unknown as Json, tx, { kind: 'initial' }))
      }
      if (tx.current === before || diagnostics.some((entry) => entry.severity === 'error')) break
    }
  }
  tx.set(['graphs', bodyId, 'boundary'], mapBoundaryItems(tx.current.graphs[bodyId]!.boundary!, (item, side) => {
    const name = (side === 'inputs' ? stateNames : stateOutputNames).get(item.id)
    if (name !== undefined) return { ...item, displayName: name }
    return side !== 'outputs' || item.binds.kind === 'unbound' ? item : { ...item, displayName: newBoundaryDisplayName(tx.current, bodyId, item.binds, 'outputs',
      { kind: 'initial', schemaResolverFor: () => resolve }) ?? 'Value' }
  }) as unknown as Json)
  const invariant = checkDocument(tx.current)
  if (invariant.some((entry) => entry.severity === 'error')) return { diagnostics: [...diagnostics, ...invariant] }
  const helperPorts = new Map<string, { inputs: Set<string>; outputs: Set<string> }>()
  for (const [name, id] of helpers) {
    const definition = tx.current.graphs[inside.has(id) ? bodyId : graphId]!
    const node = definition.nodes[id]!
    const schema = resolve(node.type)!
    const connectivity = buildGraphConnectivity(definition)(node.id)
    const elaborated = elaborateInterface(schema, node, connectivity, { promoteGhosts: false })
    if (elaborated.diagnostics.some((entry) => entry.severity === 'error' ||
      entry.code === 'elab.combo.unknownOption' || entry.code === 'elab.slot.unknownVariant'))
      fail('helperDefinition', 'A value node needed by the loop has settings that cannot be read. Its nodes were kept.')
    const inputs = elabInputsOf(elaborated)
    helperPorts.set(id, { inputs: new Set(inputs.map((row) => row.address.port)),
      outputs: new Set(elabOutputsOf(elaborated).map((row) => row.address.port)) })
    if (Object.keys(node.values).some((key) => !inputs.some((row) => valueKeyOf(row) === key)) ||
      Object.keys(branch.nodes![name]!.inputs ?? {}).some((key) => !helperPorts.get(id)!.inputs.has(key)))
      fail('helperInput', 'A value node needed by the loop no longer has one of its inputs. Its nodes were kept.')
  }
  const checkHelperPort = (endpoint: LinkEndpoint, side: 'inputs' | 'outputs'): void => {
    if (isRerouteRef(endpoint)) return
    const ports = helperPorts.get(endpoint.node)
    if (ports !== undefined && (!isPortEndpoint(endpoint) || !ports[side].has(endpoint.port)))
      fail('helperPort', 'A value node needed by the loop no longer has one of its pins. Its nodes were kept.')
  }
  const helperEndpoint = (endpoint: LinkEndpoint): boolean => !isRerouteRef(endpoint) && helperPorts.has(endpoint.node)
  const nextResolve = documentResolver(tx.current, resolve)
  const resolveNode = documentNodeResolver(tx.current, resolve)
  const boundaryDiagnostics = deriveBoundarySchema(tx.current.graphs[bodyId]!, nextResolve, parentNodes[pair.close]!.region).diagnostics
  if (boundaryDiagnostics.some((entry) => entry.code === 'doc.region.stateTypeMismatch'))
    fail('helperType', 'A value node needed by the loop cannot take one of its wired values. Its nodes were kept.')
  if (boundaryDiagnostics.some((entry) => entry.code === 'doc.region.outputRequired')) {
    // An unfinished result must remain available to wire when pruning would invalidate the frame.
    if (!keepClosingResults && repeat.closeOutputs?.length)
      return planRepeatReplacementWithResults(document, graphId, pair, available, resolve, true)
    fail('unsupported', 'These loop settings cannot be imported as Repeat. The nodes were kept.')
  }
  for (const definition of [tx.current.graphs[graphId]!, tx.current.graphs[bodyId]!]) {
    if (!Object.keys(definition.nodes).some((id) => helperPorts.has(id))) continue
    const key = (endpoint: LinkEndpoint): string => isRerouteRef(endpoint) ? `r:${endpoint.reroute}` : `n:${endpoint.node}`
    const children = new Map<string, Set<string>>()
    for (const [from, to] of [
      ...Object.values(definition.links).map((link) => [link.from, link.to] as const),
      ...Object.values(definition.nets).flatMap((net) => net.sinks.map((sink) => [net.source, sink] as const)),
    ]) {
      const source = key(from)
      if (!children.has(source)) children.set(source, new Set())
      children.get(source)!.add(key(to))
    }
    for (const id of helperPorts.keys()) if (definition.nodes[id] !== undefined) {
      const seen = new Set<string>(), pending = [...(children.get(`n:${id}`) ?? [])]
      while (pending.length > 0) {
        const next = pending.pop()!
        if (next === `n:${id}`) { fail('cycle', 'A loop input wire runs in a circle. Its nodes were kept.'); break }
        if (seen.has(next)) continue
        seen.add(next)
        pending.push(...(children.get(next) ?? []))
      }
    }
    const counterTargets = definition.id !== bodyId ? [] : Object.values(indexLinks).flatMap((link) => {
      if (link.to.kind !== 'body') return []
      const endpoint = link.to.endpoint
      return isPortEndpoint(endpoint) ? [endpoint]
        : isRerouteRef(endpoint) ? [...(rerouteInputTargets(definition, endpoint.reroute) ?? [])] : []
    })
    const solved = solveGraphTypes(definition, nextResolve, {
      resolveNode: (node) => resolveNode(definition.id, node),
      projectedInputs: counterTargets.map((to) => ({ to, type: { kind: 'concrete', name: 'INT' } })),
    })
    if (solved.diagnostics.some((entry) => (entry.severity === 'error' ||
      ['solve.linkMismatch', 'solve.listIntoScalar', 'solve.scalarIntoList', 'solve.varConflict'].includes(entry.code)) &&
      entry.refs?.some((ref) => ref.nodeId !== undefined && helperPorts.has(ref.nodeId))))
      fail('helperType', 'A value node needed by the loop cannot take one of its wired values. Its nodes were kept.')
    for (const link of Object.values(definition.links)) {
      checkHelperPort(link.from, 'outputs')
      checkHelperPort(link.to, 'inputs')
      if ((helperEndpoint(link.from) || helperEndpoint(link.to)) && solved.linkVerdicts.get(link.id) === 'mismatch')
        fail('helperType', 'A value node needed by the loop cannot take one of its wired values. Its nodes were kept.')
    }
    for (const net of Object.values(definition.nets)) {
      checkHelperPort(net.source, 'outputs')
      for (const [index, sink] of net.sinks.entries()) {
        checkHelperPort(sink, 'inputs')
        if ((helperEndpoint(net.source) || helperEndpoint(sink)) && solved.netSinkVerdicts.get(netSinkKey(net.id, index)) === 'mismatch')
          fail('helperType', 'A value node needed by the loop cannot take one of its wired values. Its nodes were kept.')
      }
    }
  }
  for (const [items, side] of [[inputs, 'inputs'], [outputs, 'outputs']] as const)
    for (const item of items) for (const binding of [item.binds, ...(item.alsoBinds ?? [])])
      if (binding.kind === 'port') checkHelperPort(binding, side)
  for (const link of Object.values(indexLinks))
    if (link.to.kind === 'body') checkHelperPort(link.to.endpoint, 'inputs')
  if (diagnostics.some((entry) => entry.severity === 'error')) return { diagnostics }
  if (branch.warning !== undefined) diagnostics.push(diag('warning', 'import', 'import.repeat.loss', branch.warning))
  return { document: tx.current, diagnostics }
}
