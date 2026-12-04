import { diag, type Diagnostic } from '../diagnostics.js'
import { documentNodeResolver, documentResolver } from '../compile/compile.js'
import { boundaryItems, type ControllerMode, type Json, type JsonObject, type WorkflowDocument } from '../format/document.js'
import { ownJson } from '../format/json.js'
import { asPortId, isPortEndpoint, isRerouteRef, type LinkEndpoint } from '../ids.js'
import { buildGraphConnectivity, elabInputsOf, elabOutputsOf, elaborateInterface } from '../schema/elaborate.js'
import { parseDinksterSchema } from '../schema/dinkster-wire.js'
import type { SchemaResolver } from '../schema/derive-boundary.js'
import { canonicalTypeIdOf } from '../schema/model.js'
import { netSinkKey, solveGraphTypes, type SolveResult } from '../schema/solve.js'
import { buildRerouteIndex, rerouteBoundaryInput, traceEndpointAll } from '../reroute.js'
import { readWhenUnset } from '../schema/widget-defaults.js'
import type { LoopMapping, LoopOutput, LoopPredicate, RepeatReplacementCase } from './import-model.js'
import { evaluatePredicate, sourceStateOf } from './plan.js'
import type { RepeatPair } from './repeat-topology.js'

/** A source remains symbolic until the loop's body and its wall are allocated. */
export type RepeatValue =
  | { readonly kind: 'endpoint'; readonly endpoint: LinkEndpoint }
  | { readonly kind: 'boundary'; readonly input: string }
  | { readonly kind: 'literal'; readonly value: Json; readonly controller?: ControllerMode }
  | { readonly kind: 'helper'; readonly node: string; readonly output: string }
  | { readonly kind: 'unset' }

type SupportedCase = Extract<RepeatReplacementCase, { repeat: unknown }>

export interface ResolvedRepeatRecipe {
  readonly branch: SupportedCase
  readonly count?: RepeatValue
  readonly elements: ReadonlyMap<string, RepeatValue>
  readonly initial: ReadonlyMap<string, RepeatValue>
  readonly next: ReadonlyMap<string, RepeatValue>
  readonly outputs: ReadonlyMap<string, RepeatValue>
  readonly helpers: ReadonlyMap<string, ReadonlyMap<string, RepeatValue>>
}

/** Resolve a whole recipe against the unchanged pair, never against partially moved wires. */
export function resolveRepeatRecipe(
  document: WorkflowDocument,
  graphId: string,
  pair: RepeatPair,
  resolve: SchemaResolver,
  keepClosingResults = false,
): { readonly recipe?: ResolvedRepeatRecipe; readonly diagnostics: readonly Diagnostic[] } {
  const diagnostics: Diagnostic[] = []
  const fail = (code: string, message: string): void => {
    diagnostics.push(diag('error', 'import', `import.repeat.${code}`, message, {
      refs: [{ graphId, nodeId: pair.open }, { graphId, nodeId: pair.close }],
    }))
  }
  const graph = document.graphs[graphId]
  const open = graph?.nodes[pair.open], close = graph?.nodes[pair.close]
  if (graph === undefined || open?.type !== pair.rule.open || close?.type !== pair.rule.from) {
    fail('source', 'The loop has changed. Import the workflow again.')
    return { diagnostics }
  }
  const nodes = { open, close }
  const schemas = {
    open: parseDinksterSchema(open.type, { body: pair.rule.openBody }).schema,
    close: parseDinksterSchema(close.type, { body: pair.rule.sourceBody }).schema,
  }
  if (schemas.open === undefined || schemas.close === undefined) {
    fail('sourceBody', 'The saved loop definition cannot be read. Its nodes were kept.')
    return { diagnostics }
  }
  if ([open, close].some((node) => node.mode !== undefined && node.mode !== 'active')) {
    fail('mode', 'Turn the loop nodes on before importing them as Repeat.')
    return { diagnostics }
  }
  if ((pair.rule.fromVersion !== undefined && close.ext?.['importer.comfyNodeVersion'] !== pair.rule.fromVersion) ||
      (pair.rule.fromSignature !== undefined && document.environment?.nodes[close.type]?.signature !== pair.rule.fromSignature)) {
    fail('version', 'This saved loop uses a different definition. Its nodes were kept.')
    return { diagnostics }
  }
  const states = { open: sourceStateOf(graph, open), close: sourceStateOf(graph, close) }
  const connectivity = buildGraphConnectivity(graph)
  const interfaces = {
    open: elaborateInterface(schemas.open, open, connectivity(open.id)),
    close: elaborateInterface(schemas.close, close, connectivity(close.id)),
  }
  let solved: SolveResult | undefined
  const inputTypeIs = (predicate: Extract<LoopPredicate, { kind: 'inputTypeIs' }>): boolean => {
    const node = nodes[predicate.node]
    if (!elabInputsOf(interfaces[predicate.node]).some((field) => field.address.port === predicate.input)) return false
    if (solved === undefined) {
      const historicalResolve: SchemaResolver = Object.assign((type: string) =>
        type === open.type ? schemas.open : type === close.type ? schemas.close : resolve(type), resolve)
      const nodeResolve = documentNodeResolver(document, historicalResolve)
      solved = solveGraphTypes(graph, documentResolver(document, historicalResolve), {
        resolveNode: (node) => nodeResolve(graphId, node),
      })
    }
    const incoming = Object.values(graph.links).filter((link) => isPortEndpoint(link.to) &&
      link.to.node === node.id && link.to.port === predicate.input)
    const nets = Object.values(graph.nets).flatMap((net) => net.sinks.flatMap((sink, index) =>
      sink.node === node.id && sink.port === predicate.input ? [{ net, index }] : []))
    const exposed = boundaryItems(graph.boundary, 'inputs').filter((item) =>
      [item.binds, ...(item.alsoBinds ?? [])].some((binding) =>
        binding.kind === 'port' && binding.node === node.id && binding.port === predicate.input))
    if (incoming.length + nets.length + exposed.length > 1) return false
    if (incoming.some((link) => solved!.linkVerdicts.get(link.id) !== 'ok') ||
        nets.some(({ net, index }) => solved!.netSinkVerdicts.get(netSinkKey(net.id, index)) !== 'ok')) return false
    const sameType = (type: ReturnType<SolveResult['portTypeOf']>): boolean =>
      type !== undefined && canonicalTypeIdOf(type) === predicate.type
    const from = incoming[0]?.from ?? nets[0]?.net.source
    if (from === undefined) return sameType(solved.portTypeOf(node.id, 'input', predicate.input))
    const producers = traceEndpointAll(graph, from, buildRerouteIndex(graph))
    return producers.length > 0 && producers.every((producer) => {
      if (producer.kind === 'output') return sameType(solved!.portTypeOf(producer.ref.node, 'output', producer.ref.port))
      if (producer.kind === 'tapValue') return sameType(solved!.portTypeOf(producer.node, 'input', producer.input))
      if (producer.kind === 'undriven') {
        const item = rerouteBoundaryInput(graph, producer.reroute)
        if (item?.binds.kind !== 'port') return false
        return sameType(solved!.fanTypeOf(item.id, false) ?? solved!.portTypeOf(item.binds.node, 'input', item.binds.port))
      }
      return false
    })
  }
  const matches = (predicate: LoopPredicate): boolean => {
    switch (predicate.kind) {
      case 'always': return true
      case 'inputTypeIs': return inputTypeIs(predicate)
      case 'not': return !matches(predicate.of)
      case 'all': return predicate.of.every(matches)
      case 'any': return predicate.of.some(matches)
      default: {
        const { node, ...local } = predicate
        return evaluatePredicate(local, states[node])
      }
    }
  }
  const branch = pair.rule.cases.find((branch) => branch.when === undefined || matches(branch.when))
  if (branch === undefined || 'unsupported' in branch) {
    fail('unsupported', branch?.unsupported ?? 'These loop settings cannot be imported as Repeat. The nodes were kept.')
    return { diagnostics }
  }
  const input = (source: 'open' | 'close', id: string): RepeatValue => {
    const node = nodes[source]
    const field = elabInputsOf(interfaces[source]).find((field) => field.address.port === id)
    if (field === undefined) {
      fail('input', 'The loop rule names an input that is not in its saved definition. Its nodes were kept.')
      return { kind: 'unset' }
    }
    const exposed = boundaryItems(graph.boundary, 'inputs').filter((item) =>
      [item.binds, ...(item.alsoBinds ?? [])].some((binding) =>
        binding.kind === 'port' && binding.node === node.id && binding.port === id))
    const drivers = [
      ...Object.values(graph.links).filter((link) => isPortEndpoint(link.to) && link.to.node === node.id && link.to.port === id).map((link) => link.from),
      ...Object.values(graph.nets).filter((net) => net.sinks.some((sink) => sink.node === node.id && sink.port === id)).map((net) => net.source),
    ]
    if (drivers.length + exposed.length > 1) {
      fail('drivers', `The loop's ${field.spec.displayName ?? id} input has more than one source. Its nodes were kept.`)
      return { kind: 'unset' }
    }
    if (exposed.length === 1) return { kind: 'boundary', input: exposed[0]!.id }
    if (drivers.length === 1) {
      let endpoint = drivers[0]!
      const seen = new Set<string>()
      while (isRerouteRef(endpoint)) {
        if (seen.has(endpoint.reroute)) {
          fail('cycle', 'A loop input wire runs in a circle. Its nodes were kept.')
          return { kind: 'unset' }
        }
        seen.add(endpoint.reroute)
        const reroute = endpoint.reroute
        const incoming = Object.values(graph.links).filter((link) => isRerouteRef(link.to) && link.to.reroute === reroute)
        if (incoming.length !== 1) {
          fail('reroute', 'A loop input wire has no single source. Its nodes were kept.')
          return { kind: 'unset' }
        }
        endpoint = incoming[0]!.from
      }
      return { kind: 'endpoint', endpoint }
    }
    const stored = node.values[id] === undefined ? node.dynamic?.[id]?.selected : node.values[id]
    const raw = stored === undefined
      ? (field.derivedValue === undefined ? readWhenUnset(field.spec) : field.derivedValue) : stored
    if (raw === undefined) return { kind: 'unset' }
    const owned = ownJson(raw)
    if (!owned.ok) {
      fail('literal', 'A saved loop value cannot be read. Its nodes were kept.')
      return { kind: 'unset' }
    }
    const controller = node.controllers?.[id]
    return { kind: 'literal', value: owned.value, ...(controller === undefined ? {} : { controller }) }
  }
  const mapping = (source: LoopMapping): RepeatValue => {
    if (source.kind === 'constant') return { kind: 'literal', value: source.value }
    if (source.kind === 'output') return { kind: 'helper', node: source.node, output: source.output }
    if (source.kind !== 'value') {
      const value = input(source.node, source.input)
      return source.kind === 'link' && value.kind === 'literal' ? { kind: 'unset' } : value
    }
    const node = nodes[source.node]
    if (!elabInputsOf(interfaces[source.node]).some((field) => field.address.port === source.input)) {
      fail('input', 'The loop rule names an input that is not in its saved definition. Its nodes were kept.')
      return { kind: 'unset' }
    }
    // Value mappings deliberately ignore wires; copy/link mappings retain them.
    const stored = node.values[source.input]
    const raw = stored === undefined ? node.dynamic?.[source.input]?.selected : stored
    if (raw === undefined) return { kind: 'unset' }
    let value: Json | undefined = raw
    const transform = source.transform
    if (transform?.kind === 'enumRename') {
      value = typeof raw === 'string' ? transform.map[raw] : undefined
      if (value === undefined) fail('enum', 'A saved loop option is not recognized. Its nodes were kept.')
    } else if (transform?.kind === 'scale') {
      value = typeof raw === 'number' ? raw * transform.factor + (transform.offset ?? 0) : undefined
      if (value === undefined || !Number.isFinite(value)) fail('number', 'A loop number cannot be read. Its nodes were kept.')
    } else if (transform?.kind === 'field') {
      for (const key of transform.path) {
        value = value !== null && typeof value === 'object' && !Array.isArray(value) && Object.hasOwn(value, key)
          ? (value as JsonObject)[key] : undefined
        if (value === undefined) break
      }
    }
    if (value === undefined) return { kind: 'unset' }
    return { kind: 'literal', value }
  }
  const output = (source: { readonly node: string; readonly output: string }): RepeatValue => {
    if (source.node !== 'open' && source.node !== 'close')
      return { kind: 'helper', node: source.node, output: source.output }
    const valid = elabOutputsOf(interfaces[source.node]).some((field) => field.address.port === source.output)
    if (!valid) {
      fail('output', 'The loop rule names an output that is not in its saved definition. Its nodes were kept.')
      return { kind: 'unset' }
    }
    return { kind: 'endpoint', endpoint: { node: nodes[source.node].id, port: asPortId(source.output) } }
  }
  const helperInputs = new Map<string, ReadonlyMap<string, RepeatValue>>()
  const outputValues = new Map<string, RepeatValue>()
  const initial = new Map<string, RepeatValue>()
  const next = new Map<string, RepeatValue>()
  const recipe: ResolvedRepeatRecipe = {
    branch,
    ...(branch.repeat.count === undefined ? {} : { count: mapping(branch.repeat.count) }),
    elements: new Map((branch.repeat.elements ?? []).map((row) => [row.id, mapping(row.source)])),
    initial,
    next,
    outputs: outputValues,
    helpers: helperInputs,
  }
  for (const row of [...(branch.repeat.elements ?? []), ...(branch.repeat.state ?? [])]) output(row.current)
  for (const row of branch.repeat.index ?? []) output(row)
  for (const row of branch.repeat.openOutputs ?? []) output(row.target)
  for (const row of branch.repeat.closeOutputs ?? []) output(row.target)
  for (const row of branch.repeat.outputs) if (row.target !== undefined) output(row.target)
  // Resolve helpers only when a surviving consumer needs them, following their dependencies backwards.
  const pending: LoopOutput[] = []
  const needValue = (value: RepeatValue | undefined): void => {
    if (value?.kind === 'helper') pending.push({ node: value.node, output: value.output })
    else if (value?.kind === 'endpoint' && isPortEndpoint(value.endpoint)) {
      if (value.endpoint.node === pair.open) pending.push({ node: 'open', output: value.endpoint.port })
      if (value.endpoint.node === pair.close) pending.push({ node: 'close', output: value.endpoint.port })
    }
  }
  const needState = (id: string): void => {
    if (initial.has(id)) return
    const row = branch.repeat.state?.find((row) => row.id === id)
    if (row === undefined) return
    const start = mapping(row.initial)
    const end = 'input' in row.next ? input('close', row.next.input) : output(row.next)
    initial.set(id, start)
    next.set(id, end)
    needValue(start)
    needValue(end)
    for (const result of branch.repeat.outputs) if (result.mode === 'state' && result.statePort === id) needFrameOutput(result.id)
  }
  const needFrameOutput = (id: string): void => {
    if (outputValues.has(id)) return
    const row = branch.repeat.outputs.find((row) => row.id === id)
    if (row === undefined) { fail('export', 'A loop result cannot be kept on its leaving pin. Its nodes were kept.'); return }
    const value = 'input' in row.source ? input('close', row.source.input) : output(row.source)
    outputValues.set(id, value)
    if (row.mode === 'state') needState(row.statePort!)
    needValue(value)
  }
  for (const row of branch.repeat.outputs) {
    const state = branch.repeat.state?.find((state) => state.id === row.statePort)
    if (row.mode === 'state' && state !== undefined && 'output' in state.next && row.id !== branch.repeat.until) continue
    const feedsOnlyHelpers = row.target === undefined && (branch.links ?? []).some((link) =>
      link.from.node === '$repeat' && link.from.output === row.id && link.to.node !== '$repeat')
    if (!feedsOnlyHelpers || row.mode === 'state' || row.id === branch.repeat.until) needFrameOutput(row.id)
  }
  for (const row of branch.repeat.state ?? []) if ('input' in row.next) needState(row.id)
  for (const value of [recipe.count, ...recipe.elements.values()]) needValue(value)
  const removed = (endpoint: LinkEndpoint): boolean => !isRerouteRef(endpoint) &&
    (endpoint.node === pair.open || endpoint.node === pair.close)
  for (const link of Object.values(graph.links)) if (!removed(link.to)) needValue({ kind: 'endpoint', endpoint: link.from })
  for (const net of Object.values(graph.nets)) if (net.sinks.some((sink) => !removed(sink)))
    needValue({ kind: 'endpoint', endpoint: net.source })
  for (const item of boundaryItems(graph.boundary, 'outputs')) if (item.binds.kind === 'port')
    needValue({ kind: 'endpoint', endpoint: item.binds })
  for (const link of branch.links ?? []) if (link.to.node === '$repeat') pending.push(link.from)
  if (keepClosingResults) for (const row of branch.repeat.closeOutputs ?? []) pending.push(row.source)
  const visited = new Set<string>()
  while (pending.length > 0) {
    const source = pending.pop()!
    const key = JSON.stringify(source)
    if (visited.has(key)) continue
    visited.add(key)
    if (source.node === 'open') {
      for (const row of branch.repeat.state ?? []) if (row.current.output === source.output) needState(row.id)
      for (const row of branch.repeat.openOutputs ?? []) if (row.target.output === source.output) pending.push(row.source)
    } else if (source.node === 'close') {
      for (const row of branch.repeat.outputs) if (row.target?.output === source.output) needFrameOutput(row.id)
      for (const row of branch.repeat.closeOutputs ?? []) if (row.target.output === source.output) pending.push(row.source)
    } else if (source.node === '$repeat') {
      needFrameOutput(source.output)
    } else {
      const helper = branch.nodes?.[source.node]
      if (helper === undefined || helperInputs.has(source.node)) continue
      const inputs = new Map(Object.entries(helper.inputs ?? {}).map(([input, source]) => [input, mapping(source)]))
      helperInputs.set(source.node, inputs)
      for (const value of inputs.values()) needValue(value)
      for (const link of branch.links ?? []) if (link.to.node === source.node) pending.push(link.from)
    }
  }
  const literals = [recipe.count, ...recipe.elements.values(), ...recipe.initial.values(), ...recipe.next.values(),
    ...recipe.outputs.values(), ...[...recipe.helpers.values()].flatMap((inputs) => [...inputs.values()])]
  for (const value of literals) if (value?.kind === 'literal' && !ownJson(value.value).ok)
    fail('literal', 'A saved loop value cannot be read. Its nodes were kept.')
  const keptBranch = { ...branch, repeat: { ...branch.repeat,
    ...(branch.repeat.state === undefined ? {} : { state: branch.repeat.state.filter((row) => initial.has(row.id)) }),
  } }
  return diagnostics.some((entry) => entry.severity === 'error') ? { diagnostics } : { recipe: { ...recipe, branch: keptBranch }, diagnostics }
}
