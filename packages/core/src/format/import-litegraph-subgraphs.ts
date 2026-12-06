import { diag, type Diagnostic } from '../diagnostics.js'
import { occurrenceKey, type NodeId } from '../ids.js'
import { checkDocument } from '../invariants.js'
import { rerouteInputTargets } from '../reroute.js'
import { deriveBoundarySchema, resolveBoundaryRoute } from '../schema/derive-boundary.js'
import { inputsOf, outputsOf, type NodeSchema, type TypeExpr } from '../schema/model.js'
import { primitiveOf } from '../primitive.js'
import type { BoundaryBinding, BoundaryItem, GraphDef, Json, JsonObject, OccurrenceTopology, WorkflowDocument } from './document.js'
import type { ImportLitegraphResult } from './import-litegraph.js'
import { ownJson } from './json.js'
import { validateDocumentShape } from './validate.js'
import { boundaryItems, boundaryOf } from './document.js'

type Mutable = { [key: string]: any }
type FlatImporter = (
  graph: JsonObject,
  resolve: (type: string) => NodeSchema | undefined,
  definitions: WorkflowDocument['graphs'],
) => ImportLitegraphResult

interface Definition {
  raw: Mutable
  inputNode: number
  outputNode: number
  schema?: NodeSchema
  view?: Mutable
}

const object = (value: unknown): value is JsonObject =>
  value !== null && typeof value === 'object' && !Array.isArray(value)
const integerId = (value: unknown): boolean =>
  (typeof value === 'number' && Number.isSafeInteger(value)) ||
  (typeof value === 'string' && /^-?(0|[1-9][0-9]*)$/.test(value) && Number.isSafeInteger(Number(value)))
const nodeEnd = (end: Mutable, node: string): boolean => end['node'] === node
const importedSlotType = (value: unknown): TypeExpr => {
  if (Array.isArray(value)) return { kind: 'concrete', name: 'COMBO' }
  if (typeof value !== 'string' || value === '*' || value === 'COMFY_MULTITYPED_V3') return { kind: 'wildcard' }
  if (value === 'COMFY_MATCHTYPE_V3') return { kind: 'variable', templateId: 'T' }
  // ComfyUI's FLOATS is a list of numbers, Dinkster's list<FLOAT>.
  if (value === 'FLOATS') return { kind: 'list', element: { kind: 'concrete', name: 'FLOAT' } }
  const names = value.split(',').map((name) => name.trim()).filter(Boolean)
  return names.length > 1 ? { kind: 'union', names } : { kind: 'concrete', name: names[0] ?? value }
}

/** Object links are used by schema-v1 graphs, including definitions in v0.4 files. */
function normalizeLinks(graph: Mutable): void {
  if (!Array.isArray(graph['links'])) return
  graph['links'] = graph['links'].map((link: unknown) => object(link)
    ? [link['id'], link['origin_id'], link['origin_slot'], link['target_id'], link['target_slot'], link['type'] ?? '*']
    : link)
}

/** Foreign definitions are decoded with the same positional-port rules as root nodes. */
export function importLitegraphSubgraphs(
  input: JsonObject,
  resolve: (type: string) => NodeSchema | undefined,
  importFlat: FlatImporter,
): ImportLitegraphResult {
  const diagnostics: Diagnostic[] = []
  const fail = (code: string, message: string): void => {
    diagnostics.push(diag('error', 'import', code, message))
  }
  // The caller owns ingress; this working copy is never shared with the result.
  const root: Mutable = JSON.parse(JSON.stringify(input))
  const definitions = new Map<string, Definition>()
  const collect = (graph: Mutable, depth: number): void => {
    normalizeLinks(graph)
    const defs = graph['definitions']
    if (defs === undefined) return
    if (!object(defs) || (defs['subgraphs'] !== undefined && !Array.isArray(defs['subgraphs']))) {
      fail('import.subgraphs.invalid', 'definitions.subgraphs must be an array in an object')
      return
    }
    if (depth > 64 || definitions.size > 1024) {
      fail('import.subgraphs.budget', 'subgraph nesting or definition count exceeds the import budget')
      return
    }
    for (const raw of (defs['subgraphs'] ?? []) as Json[]) {
      if (definitions.size >= 1024) {
        fail('import.subgraphs.budget', 'workflow exceeds 1024 definitions')
        break
      }
      if (!object(raw) || typeof raw['id'] !== 'string' || !raw['id'] || ['g0', '__proto__'].includes(raw['id']) || !Array.isArray(raw['nodes'])) {
        fail('import.subgraphs.invalid', 'each subgraph needs a unique non-root string id and nodes array')
        continue
      }
      if (definitions.has(raw['id'])) {
        fail('import.subgraphs.duplicateId', `duplicate subgraph definition '${raw['id']}'`)
        continue
      }
      const mutable = raw as Mutable
      mutable['inputs'] ??= []
      mutable['outputs'] ??= []
      mutable['links'] ??= []
      normalizeLinks(mutable)
      if (!Array.isArray(mutable['links']) || mutable['links'].some((link) => !Array.isArray(link) || link.length < 5)) {
        fail('import.subgraphs.invalid', `subgraph '${raw['id']}' has malformed links`)
        continue
      }
      if (![mutable['inputs'], mutable['outputs']].every((slots) => Array.isArray(slots) && slots.every((slot) =>
        object(slot) && typeof slot['id'] === 'string' && slot['id'].length > 0 && slot['id'] !== '__proto__' &&
        (slot['type'] === undefined || typeof slot['type'] === 'string') &&
        (slot['linkIds'] === undefined || Array.isArray(slot['linkIds']))))) {
        fail('import.subgraphs.invalid', `subgraph '${raw['id']}' has malformed boundary slots`)
        continue
      }
      if ([mutable['inputs'], mutable['outputs']].some((slots) =>
        new Set(slots.map((slot: Mutable) => slot['id'])).size !== slots.length)) {
        fail('import.subgraphs.invalid', `subgraph '${raw['id']}' has duplicate boundary slot IDs`)
        continue
      }
      if ([mutable['inputNode'], mutable['outputNode']].some((node) => node !== undefined &&
        (!object(node) || (node['id'] !== undefined && !integerId(node['id']))))) {
        fail('import.subgraphs.invalid', `subgraph '${raw['id']}' has malformed boundary nodes`)
        continue
      }
      const inputId = Number(mutable['inputNode']?.['id'] ?? -10)
      const outputId = Number(mutable['outputNode']?.['id'] ?? -20)
      if (inputId === outputId || mutable['nodes'].some((node: Mutable) =>
        integerId(node?.['id']) && [inputId, outputId].includes(Number(node['id'])))) {
        fail('import.subgraphs.invalid', `subgraph '${raw['id']}' has colliding boundary node IDs`)
        continue
      }
      const inputNode = mutable['nodes'].reduce((max: number, node: Mutable) =>
        integerId(node?.['id']) ? Math.max(max, Number(node['id'])) : max, 0) + 1
      if (!Number.isSafeInteger(inputNode + 1)) {
        fail('import.subgraphs.invalid', `subgraph '${raw['id']}' exhausts node IDs`)
        continue
      }
      definitions.set(raw['id'], { raw: mutable, inputNode, outputNode: inputNode + 1 })
      collect(mutable, depth + 1)
    }
    delete graph['definitions']
  }
  collect(root, 0)
  if (diagnostics.length) return { diagnostics }
  if (!definitions.size) return importFlat(root as JsonObject, resolve, {})
  for (const graph of [root, ...[...definitions.values()].map((def) => def.raw)]) {
    if (!Array.isArray(graph['nodes']) || graph['nodes'].some((node: unknown) => !object(node) ||
      !integerId(node['id']) || Number(node['id']) < 0 || typeof node['type'] !== 'string' ||
      [node['inputs'], node['outputs']].some((slots) => slots !== undefined && (!Array.isArray(slots) || slots.some((slot) => !object(slot)))))) {
      fail('import.subgraphs.invalid', 'subgraph workflows require well-formed nodes and slot arrays')
    }
    if (graph['links'] !== undefined && (!Array.isArray(graph['links']) || graph['links'].some((link: unknown) =>
      !Array.isArray(link) || link.length < 5 || link.slice(0, 5).some((id) => !integerId(id))))) {
      fail('import.subgraphs.invalid', 'subgraph workflows require integer link endpoints')
    }
  }
  if (diagnostics.length) return { diagnostics }

  const graphs: Record<string, GraphDef> = Object.create(null)
  const views: Record<string, any> = Object.create(null)
  const schemas = new Map<string, NodeSchema>()
  const localResolve = (type: string): NodeSchema | undefined => schemas.get(type) ?? resolve(type)
  const visiting = new Set<string>()
  const done = new Set<string>()
  const definitionTopologies = new Map<string, readonly OccurrenceTopology[]>()
  const instances = [root, ...[...definitions.values()].map((def) => def.raw)]
    .flatMap((graph) => Array.isArray(graph['nodes']) ? graph['nodes'] as Mutable[] : [])

  const retainGeneratedGraphs = (document: WorkflowDocument, owner: string): void => {
    const generated = Object.entries(document.graphs).filter(([id]) => id !== 'g0' && !Object.hasOwn(graphs, id))
    if (generated.length === 0) return
    const ids = new Map<string, string>()
    for (const [id] of generated) {
      let target = id
      for (let suffix = 2; graphs[target] !== undefined || ids.has(target); suffix++)
        target = `${owner}-${id}-${suffix}`
      ids.set(id, target)
    }
    for (const graph of Object.values(document.graphs)) {
      for (const node of Object.values(graph.nodes) as Mutable[]) {
        if (typeof node.type !== 'string' || !node.type.startsWith('#')) continue
        const target = ids.get(node.type.slice(1))
        if (target !== undefined) node.type = `#${target}`
      }
    }
    for (const [id, graph] of generated) {
      const target = ids.get(id)!
      graphs[target] = { ...graph, id: target as GraphDef['id'] }
      const view = document.view.graphs[id]
      if (view !== undefined) views[target] = view
    }
    for (const [id] of generated) {
      const graph = graphs[ids.get(id)!]!
      const occurrence = Object.values(document.graphs).flatMap((definition) => Object.values(definition.nodes))
        .find((node) => node.type === `#${graph.id}`)
      const derived = deriveBoundarySchema(graph, localResolve, occurrence?.region)
      if (derived.schema) schemas.set(derived.schema.type, derived.schema)
    }
    definitionTopologies.set(owner, Object.values(document.occurrenceTopologies ?? {}).map((topology) => ({
      ...topology,
      bodyGraph: (ids.get(topology.bodyGraph) ?? topology.bodyGraph) as OccurrenceTopology['bodyGraph'],
    })))
  }

  // Legacy proxy entries address widgets by node/name rather than by boundary slot.
  const proxySlots = new WeakMap<object, (string | undefined)[]>()
  const proxyControllers = new WeakMap<object, Map<number, string>>()
  const preparedControllers = new WeakMap<object, Mutable>()
  const exposeProxy = (def: Definition, nodeId: string, name: string, seen: Set<string>, disambiguator?: string): string | undefined => {
    const key = `${def.raw['id']}/${nodeId}/${name}/${disambiguator ?? ''}`
    if (seen.has(key)) return undefined
    seen.add(key)
    if (nodeId === '-1') return def.raw['inputs'].find((slot: Mutable) => slot['name'] === name)?.['id']
    const node = def.raw['nodes'].find((candidate: Mutable) => String(candidate['id']) === nodeId)
    if (!node) return undefined
    if (node['type'] === 'PrimitiveNode' && name === 'value') {
      const id = `proxy-primitive-${nodeId}`
      if (!def.raw['inputs'].some((slot: Mutable) => slot['id'] === id)) {
        def.raw['inputs'].push({ id, name: id, label: name, type: node['outputs']?.[0]?.['type'] ?? '*', proxyPrimitive: nodeId })
      }
      return id
    }
    if (!node['inputs']?.some((slot: Mutable) => slot['name'] === name || slot['widget']?.['name'] === name)) {
      let prefix: RegExpExecArray | null
      while ((prefix = /^(\d+):\s*/.exec(name)) !== null) {
        disambiguator = prefix[1]
        name = name.slice(prefix[0].length)
      }
    }
    const child = definitions.get(node['type'])
    let portName = name
    if (child) {
      const matchesTarget = (slot: Mutable, index: number): boolean => {
        const wire = child.raw['links'].find((link: any[]) => Number(link[1]) === -10 && link[2] === index)
        const target = wire && child.raw['nodes'].find((candidate: Mutable) => Number(candidate['id']) === Number(wire[3]))
        const input = target?.['inputs']?.[wire[4]]
        return disambiguator === undefined ? slot['name'] === name || slot['id'] === name
          : String(target?.['id']) === disambiguator && (input?.['name'] === name || input?.['widget']?.['name'] === name)
      }
      const matches = child.raw['inputs'].filter(matchesTarget)
      const exact = matches.length === 1 ? matches[0] : undefined
      if (exact) portName = exact['name']
      else {
        const proxies = node['properties']?.['proxyWidgets']
        const candidates = Array.isArray(proxies) ? proxies.filter((entry) => Array.isArray(entry) && entry[1] === name &&
          (disambiguator === undefined || String(entry[0]) === disambiguator)) : []
        const proxy = candidates.length === 1 ? candidates[0] : undefined
        if (!proxy) return undefined
        const childId = exposeProxy(child, String(proxy[0]), String(proxy[1]), seen)
        const slot = child.raw['inputs'].find((slot: Mutable) => slot['id'] === childId)
        if (!slot) return undefined
        portName = slot['name']
      }
    }
    node['inputs'] ??= []
    let index = node['inputs'].findIndex((slot: Mutable) => slot['name'] === portName || slot['widget']?.['name'] === portName)
    if (index < 0) {
      index = node['inputs'].length
      node['inputs'].push({ name: portName, widget: { name: portName }, link: null })
    }
    const existing = def.raw['links'].find((link: any[]) =>
      Number(link[1]) === -10 && Number(link[3]) === Number(nodeId) && link[4] === index)
    if (existing) return def.raw['inputs'][existing[2]]?.['id']
    // A connected inner widget already has a driver; its stored value stays dormant.
    if (def.raw['links'].some((link: any[]) => Number(link[3]) === Number(nodeId) && link[4] === index)) return undefined
    const boundaryIndex = def.raw['inputs'].length
    const id = `proxy-${nodeId}-${index}`
    const linkId = Math.max(0, ...def.raw['links'].map((link: any[]) => Number(link[0]))) + 1
    def.raw['inputs'].push({ id, name: id, label: name, type: '*', linkIds: [linkId] })
    def.raw['links'].push([linkId, -10, boundaryIndex, Number(nodeId), index, '*'])
    node['inputs'][index]['widget'] ??= { name: portName }
    node['inputs'][index]['link'] = linkId
    return id
  }
  for (const node of instances) {
    const def = definitions.get(node?.['type'])
    const proxies = node?.['properties']?.['proxyWidgets']
    if (!def || !Array.isArray(proxies) || !proxies.length) continue
    const controllers = new Map<number, string>()
    proxyControllers.set(node, controllers)
    // Canvas previews are serialize:false widgets, not executable inputs or
    // entries in widgets_values. Keep their raw promotion metadata only.
    const serialized = proxies.filter((entry) => !Array.isArray(entry) || entry[1] !== '$$canvas-image-preview')
    proxySlots.set(node, serialized.map((entry, index) => {
      if (!Array.isArray(entry) || !integerId(entry[0]) || typeof entry[1] !== 'string') return undefined
      if (entry[1] === 'control_after_generate') {
        const target = def.raw['nodes'].find((candidate: Mutable) => String(candidate['id']) === String(entry[0]))
        const schema = target && resolve(target['type'])
        const widgets = schema ? inputsOf(schema).filter((item) => item.widget?.controller !== undefined) : []
        if (widgets.length !== 1 && target?.['type'] !== 'PrimitiveNode') return undefined
        const id = exposeProxy(def, String(entry[0]), target?.['type'] === 'PrimitiveNode' ? 'value' : widgets[0]!.id, new Set())
        if (id) controllers.set(index, id)
        return id
      }
      return exposeProxy(def, String(entry[0]), entry[1], new Set(), integerId(entry[2]) ? String(entry[2]) : undefined)
    }))
  }

  const prepareInstances = (raw: Mutable, graphId: string): void => {
    for (const node of raw['nodes'] ?? []) {
      const def = definitions.get(node?.['type'])
      if (!def?.schema) continue
      const values: Mutable = {}
      const controllers: Mutable = {}
      const rawValues = node['widgets_values_named'] ?? node['widgets_values']
      const proxies = proxySlots.get(node)
      const widgets = inputsOf(def.schema).filter((item) => item.widget !== undefined)
      const ids = proxies ?? widgets.map((item) => item.id)
      if (Array.isArray(rawValues)) {
        for (const [index, value] of rawValues.entries()) {
          const id = ids[index]
          const controllerId = proxyControllers.get(node)?.get(index)
          if (controllerId !== undefined && typeof value === 'boolean') controllers[controllerId] = value ? 'randomize' : 'fixed'
          else if (controllerId !== undefined && ['fixed', 'increment', 'decrement', 'randomize'].includes(value)) controllers[controllerId] = value
          else if (id !== undefined && controllerId === undefined) values[id] = value
          else diagnostics.push(diag('warning', 'import', 'import.subgraphs.widgetUnresolved', `Subgraph ${node['id']}: promoted widget ${index} has no matching input`, {
            refs: [{ graphId, nodeId: `n${node['id']}` }],
          }))
        }
      } else if (object(rawValues)) {
        for (const slot of def.raw['inputs']) {
          const key = Object.hasOwn(rawValues, slot['id']) ? slot['id'] : slot['name']
          if (Object.hasOwn(rawValues, key)) values[slot['id']] = rawValues[key]
        }
      }
      node['type'] = def.schema.type
      preparedControllers.set(node, controllers)
      node['properties'] = { ...node['properties'], 'dinkster.importedSubgraph': def.raw['id'], 'dinkster.rawWidgets': rawValues ?? [] }
      node['widgets_values'] = values
      // The flat importer must decode boundary IDs, not the foreign widget names.
      delete node['widgets_values_named']
      for (const side of ['inputs', 'outputs']) {
        // Instance sockets can omit widget-only boundaries; links index this sparse array.
        node[side] = (node[side] ?? def.raw[side]).map((slot: Mutable) => {
          const matches = def.raw[side].filter((candidate: Mutable) => candidate['id'] === slot['name'] || candidate['name'] === slot['name'])
          const boundary = matches.length === 1 ? matches[0] : undefined
          return { ...slot, name: boundary?.['id'] ?? slot['name'] }
        })
      }
    }
  }

  const translate = (raw: Mutable, graphId = 'g0'): WorkflowDocument | undefined => {
    prepareInstances(raw, graphId)
    const result = importFlat(raw as JsonObject, localResolve, graphs)
    diagnostics.push(...result.diagnostics.map((entry) => entry.refs === undefined ? entry : { ...entry,
      refs: entry.refs.map((ref) => ref.graphId === 'g0' ? { ...ref, graphId } : ref),
    }))
    if (!result.document) return undefined
    const doc: Mutable = JSON.parse(JSON.stringify(result.document))
    for (const [id, node] of Object.entries(doc['graphs']['g0']['nodes']) as [string, Mutable][]) {
      const def = [...definitions.values()].find((candidate) => candidate.schema?.type === node['type'])
      if (!def) continue
      const source = raw['nodes'].find((candidate: Mutable) => `n${candidate?.['id']}` === id)
      for (const slot of def.raw['inputs']) {
        if (slot['proxyPrimitive'] !== undefined && Object.hasOwn(source['widgets_values'], slot['id'])) {
          node['values'][slot['id']] = source['widgets_values'][slot['id']]
        }
      }
      node['controllers'] = { ...node['controllers'], ...preparedControllers.get(source) }
      node['ext'] = { ...node['ext'], 'importer.subgraphWidgets': {
        values: source['properties']['dinkster.rawWidgets'], proxies: source['properties']['proxyWidgets'] ?? [],
      } }
    }
    return doc as WorkflowDocument
  }

  const visit = (id: string, depth: number): void => {
    if (done.has(id)) return
    if (visiting.has(id) || depth > 64) {
      fail('import.subgraphs.cycle', `recursive subgraph definition '${id}' or excessive instance depth`)
      return
    }
    visiting.add(id)
    const def = definitions.get(id)!
    for (const node of def.raw['nodes']) if (definitions.has(node?.['type'])) visit(node['type'], depth + 1)
    if (diagnostics.some((item) => item.severity === 'error')) return
    const probeType = `litegraph-boundary:${id}`
    const probe: NodeSchema = {
      type: probeType, displayName: 'Import boundary', category: '', source: 'subgraph', isOutputNode: false,
      body: [
        ...def.raw['inputs'].map((_: unknown, index: number) => ({ kind: 'output', id: `i${index}`, type: { kind: 'wildcard' } })),
        ...def.raw['outputs'].map((_: unknown, index: number) => ({ kind: 'input', id: `o${index}`, type: { kind: 'wildcard' }, optional: true })),
      ],
    }
    schemas.set(probeType, probe)
    const inputId = def.raw['inputNode']?.['id'] ?? -10
    const outputId = def.raw['outputNode']?.['id'] ?? -20
    def.raw['links'] ??= []
    for (const link of def.raw['links']) {
      if (!Array.isArray(link)) continue
      for (const [nodeIndex, slotIndex, sentinel, replacement, side] of [
        [1, 2, inputId, def.inputNode, 'inputs'],
        [3, 4, outputId, def.outputNode, 'outputs'],
      ] as const) {
        if (Number(link[nodeIndex]) !== Number(sentinel)) continue
        if (link[slotIndex] === -1) {
          const matches = def.raw[side].flatMap((slot: Mutable, index: number) => slot['linkIds']?.includes(link[0]) ? [index] : [])
          if (matches.length === 1) link[slotIndex] = matches[0]
        }
        link[nodeIndex] = replacement
      }
    }
    // LiteGraph normalizeConfiguredTopology prefers input.link, otherwise document order.
    const deliveries = new Map<string, any[]>()
    const remapped = new Map<number, number>()
    for (const link of def.raw['links']) {
      const key = `${link[3]}:${link[4]}`
      const previous = deliveries.get(key)
      if (previous === undefined) deliveries.set(key, link)
      else {
        if (link[3] === def.outputNode) {
          if (link[1] === previous[1] && link[2] === previous[2] && link[5] === previous[5]) continue
          fail('import.subgraphs.boundaryUnsupported', `subgraph '${id}' has multiple drivers for an output boundary`)
          return
        }
        const target = def.raw['nodes'].find((node: Mutable) => Number(node?.['id']) === Number(link[3]))
        const preferred = target?.['inputs']?.[link[4]]?.['link']
        const winner = preferred === link[0] && preferred !== previous[0] ? link : previous
        const loser = winner === link ? previous : link
        deliveries.set(key, winner)
        remapped.set(loser[0], winner[0])
        diagnostics.push(diag('info', 'import', 'import.subgraphs.duplicateDelivery', `subgraph '${id}' has competing links at ${key}; LiteGraph selects link ${winner[0]}`))
      }
    }
    def.raw['links'] = [...deliveries.values()]
    for (const node of def.raw['nodes']) for (const slot of node?.['inputs'] ?? []) {
      const seen = new Set<number>()
      while (remapped.has(slot['link']) && !seen.has(slot['link'])) {
        seen.add(slot['link'])
        slot['link'] = remapped.get(slot['link'])
      }
    }
    // Saved linkIds choose the promoted widget, but raw links still carry every delivery.
    for (const [index, slot] of def.raw['inputs'].entries()) {
      const listed = slot['linkIds']?.map((id: number) => def.raw['links'].find((link: any[]) =>
        link[0] === id && link[1] === def.inputNode && link[2] === index)) ?? []
      const primary = listed.find((link: any[] | undefined) => {
        const target = link && def.raw['nodes'].find((node: Mutable) => Number(node['id']) === Number(link[3]))
        return Boolean(target?.['inputs']?.[link?.[4] ?? -1]?.['widget'])
      })
      if (!primary) continue
      const conflicts = def.raw['links'].filter((link: any[]) =>
        link[1] === def.inputNode && link[2] === index && !slot['linkIds'].includes(link[0]) &&
        JSON.stringify(importedSlotType(link[5])) !== JSON.stringify(importedSlotType(primary[5])))
      if (conflicts.length) diagnostics.push(diag('warning', 'import', 'import.subgraphs.boundaryTypeConflict',
        `Input '${slot['id']}' promotes link ${primary[0]}; retained unlisted links have conflicting types`,
        { refs: [{ graphId: id, portId: slot['id'], direction: 'input' }],
          data: { graphId: id, boundaryId: slot['id'], rowName: slot['label'] ?? slot['name'], promotedLink: primary[0], conflictingLinks: conflicts.map((link: any[]) => link[0]) } }))
      const first = def.raw['links'].findIndex((link: any[]) => link[1] === def.inputNode && link[2] === index)
      def.raw['links'].splice(def.raw['links'].indexOf(primary), 1)
      def.raw['links'].splice(first, 0, primary)
    }
    def.raw['nodes'].push(
      { id: def.inputNode, type: probeType, outputs: def.raw['inputs'].map((_: unknown, index: number) => ({ name: `i${index}` })) },
      { id: def.outputNode, type: probeType, inputs: def.raw['outputs'].map((_: unknown, index: number) => ({ name: `o${index}` })) },
    )
    const doc = translate(def.raw, id)
    if (!doc) return
    retainGeneratedGraphs(doc, id)
    const body = JSON.parse(JSON.stringify(doc.graphs['g0'])) as Mutable
    for (const [netId, net] of Object.entries(body['nets']) as [string, Mutable][]) {
      if (!nodeEnd(net['source'], `n${def.inputNode}`) && !net['sinks'].some((sink: Mutable) => nodeEnd(sink, `n${def.outputNode}`))) continue
      for (const sink of net['sinks']) {
        const linkId = `l${body['nextOrdinal']++}`
        body['links'][linkId] = { id: linkId, from: net['source'], to: sink }
      }
      delete body['nets'][netId]
    }
    def.view = JSON.parse(JSON.stringify(doc.view.graphs['g0']))
    const nativeBody = body as GraphDef
    const links = Object.values(nativeBody.links)
    const terminalOutput = (end: Mutable): Mutable => {
      const seen = new Set<string>()
      while (typeof end['reroute'] === 'string') {
        const id = end['reroute']
        if (seen.has(id)) return {}
        seen.add(id)
        const drivers = links.filter((link) => (link.to as Mutable)['reroute'] === id)
        if (drivers.length !== 1) return {}
        end = drivers[0]!.from
      }
      return end
    }
    const bind = (end: any): Exclude<BoundaryBinding, { kind: 'unbound' }> | undefined =>
      typeof end.node === 'string' && typeof end.port === 'string' && end.node !== `n${def.inputNode}` && end.node !== `n${def.outputNode}`
        ? { kind: 'port', ...end } : undefined
    const authoredBindings = (side: 'inputs' | 'outputs', index: number): BoundaryBinding[] =>
      def.raw['links'].flatMap((link: any[]) => {
        const nodeIndex = side === 'inputs' ? 3 : 1
        const slotIndex = side === 'inputs' ? 4 : 2
        const boundaryNodeIndex = side === 'inputs' ? 1 : 3
        const boundarySlotIndex = side === 'inputs' ? 2 : 4
        if (link[boundaryNodeIndex] !== (side === 'inputs' ? def.inputNode : def.outputNode) || link[boundarySlotIndex] !== index) return []
        const nodeId = `n${link[nodeIndex]}`
        if (!nativeBody.nodes[nodeId]) return []
        const rawNode = def.raw['nodes'].find((node: Mutable) => Number(node['id']) === Number(link[nodeIndex]))
        const port = rawNode?.[side]?.[link[slotIndex]]?.['name']
        return typeof port === 'string' && port.length > 0 ? [{ kind: 'port', node: nodeId, port }] : []
      })
    let unsupported = false
    const boundary = (side: 'inputs' | 'outputs'): BoundaryItem[] => def.raw[side].flatMap((slot: Mutable, index: number) => {
      if (side === 'inputs' && slot['proxyPrimitive'] !== undefined) {
        // The input shows the value field of the primitive the PrimitiveNode became.
        const node = `n${slot['proxyPrimitive']}` as keyof GraphDef['nodes'] & string
        const primitive = nativeBody.nodes[node]
        const schema = primitive && localResolve(primitive.type)
        const shape = schema && primitiveOf(schema)
        if (shape === undefined) { unsupported = true; return [] }
        return [{ id: slot['id'], displayName: slot['label'] ?? slot['name'] ?? slot['id'],
          binds: { kind: 'port', node, port: shape.value.id } as BoundaryBinding, promoted: true }]
      }
      const hasAuthoredLink = def.raw['links'].some((link: any[]) => side === 'inputs'
        ? link[1] === def.inputNode && link[2] === index
        : link[3] === def.outputNode && link[4] === index)
      if (!hasAuthoredLink) return [{ id: slot['id'], displayName: slot['label'] ?? slot['name'] ?? slot['id'], binds: { kind: 'unbound', type: importedSlotType(slot['type']) } }]
      const ends = side === 'inputs'
        ? links.filter((link) => nodeEnd(link.from, `n${def.inputNode}`) && (link.from as any).port === `i${index}`).map((link) => link.to)
        : links.filter((link) => nodeEnd(link.to, `n${def.outputNode}`) && (link.to as any).port === `o${index}`).map((link) => link.from)
      const bindings = ends.map((end) => {
        if (side === 'inputs' && 'reroute' in end) {
          const targets = rerouteInputTargets(nativeBody, end.reroute)
          return targets?.length ? { kind: 'port' as const, ...targets[0]!, viaReroute: end.reroute } : undefined
        }
        return bind(side === 'outputs' ? terminalOutput(end) : end)
      })
      if (!bindings.length || bindings.some((item) => !item) || (side === 'outputs' && bindings.length !== 1)) {
        const authored = authoredBindings(side, index)
        if (!authored.length || (side === 'outputs' && authored.length !== 1)) {
          unsupported = true
          return []
        }
        const primary = authored[0]!
        const rawLink = def.raw['links'].find((link: any[]) => link[1] === def.inputNode && link[2] === index)
        const target = rawLink && def.raw['nodes'].find((node: Mutable) => Number(node['id']) === Number(rawLink[3]))
        const promoted = side === 'inputs' && Boolean(target?.['inputs']?.[rawLink[4]]?.['widget'])
        return [{ id: slot['id'], displayName: slot['label'] ?? slot['name'] ?? slot['id'], binds: primary,
          ...(authored.length > 1 ? { alsoBinds: authored.slice(1) } : {}),
          ...(promoted ? { promoted: true } : {}),
        }]
      }
      const primary = bindings[0]!
      const rawLink = def.raw['links'].find((link: any[]) => link[1] === def.inputNode && link[2] === index)
      const target = rawLink && def.raw['nodes'].find((node: Mutable) => Number(node['id']) === Number(rawLink[3]))
      const authority = nativeBody.nodes[primary.node]
      const authoritySchema = authority && localResolve(authority.type)
      const promoted = side === 'inputs' && (primary.viaReroute === undefined
        ? Boolean(target?.['inputs']?.[rawLink[4]]?.['widget'])
        : authoritySchema !== undefined && inputsOf(authoritySchema).some((input) => input.id === primary.port && input.widget !== undefined))
      return [{ id: slot['id'], displayName: slot['label'] ?? slot['name'] ?? slot['id'], binds: primary,
        ...(bindings.length > 1 ? { alsoBinds: bindings.slice(1) as BoundaryBinding[] } : {}),
        ...(promoted ? { promoted: true } : {}),
      }]
    })
    const authoredInstances = [root, ...[...definitions.values()].map((definition) => definition.raw)]
      .flatMap((graph) => graph['nodes']
        .filter((node: Mutable) => node['type'] === id || node['type'] === `#${id}`)
        .map((node: Mutable) => ({ graph, node })))
    const candidate: GraphDef = {
      ...nativeBody, id: id as GraphDef['id'], name: def.raw['name'] ?? id,
      nodes: Object.fromEntries(Object.entries(nativeBody.nodes).filter(([key]) => key !== `n${def.inputNode}` && key !== `n${def.outputNode}`)),
      links: Object.fromEntries(Object.entries(nativeBody.links).filter(([, link]) =>
        !nodeEnd(link.from, `n${def.inputNode}`) && !nodeEnd(link.to, `n${def.outputNode}`))),
      boundary: boundaryOf(boundary('inputs').map((item) => {
        const rawSlot = def.raw['inputs'].find((slot: Mutable) => slot['id'] === item.id)
        if (!authoredInstances.length || authoredInstances.some(({ graph, node }) =>
          (node['inputs'] ?? def.raw['inputs']).some((input: Mutable, index: number) =>
            (input['name'] === item.id || input['name'] === rawSlot?.['name']) &&
            (input['link'] != null || graph['links']?.some((link: any[]) =>
              Number(link[3]) === Number(node['id']) && Number(link[4]) === index))))) return item
        const bindings = [item.binds, ...(item.alsoBinds ?? [])].filter((binding) => {
          if (binding.kind !== 'port' || binding.viaReroute !== undefined) return true
          const node = nativeBody.nodes[binding.node]
          const schema = node && localResolve(node.type)
          if (!schema) return true
          const rawNode = def.raw['nodes'].find((raw: Mutable) => `n${raw['id']}` === binding.node)
          if (rawNode?.['inputs']?.some((input: Mutable) => input['name'] === binding.port && input['widget'])) return true
          const route = resolveBoundaryRoute(schema, binding, 'input', node.values, node.dynamic)
          if (route.ok || route.code !== 'boundary.unknownPort') return true
          diagnostics.push(diag('warning', 'import', 'import.subgraphs.obsoleteInput',
            `Subgraph ${id}: '${item.displayName}' targets absent '${node.type}.${binding.port}'; left unconnected`,
            { refs: [{ graphId: id, nodeId: binding.node, portId: binding.port, direction: 'input' }],
              data: { graphId: id, boundaryId: item.id, nodeId: binding.node, port: binding.port, rowName: item.displayName } }))
          return false
        })
        if (bindings.length === 1 && bindings[0] === item.binds && !item.alsoBinds) return item
        const { alsoBinds: _alsoBinds, promoted: _promoted, ...rest } = item
        return {
          ...rest,
          binds: bindings[0] ?? { kind: 'unbound' as const, type: importedSlotType(rawSlot?.['type']) },
          ...(bindings.length > 1 ? { alsoBinds: bindings.slice(1) } : {}),
          ...(bindings.length > 0 && item.promoted ? { promoted: true } : {}),
        }
      }), boundary('outputs')),
    }
    const derived = deriveBoundarySchema(candidate, localResolve)
    const deriveErrors = derived.diagnostics.filter((item) => item.severity === 'error')
    if (unsupported) {
      fail('import.subgraphs.boundaryUnsupported', `subgraph '${id}' cannot preserve an authored boundary endpoint`)
      return
    }
    const unresolvedBoundary = deriveErrors.length > 0 || !derived.schema
    const outputBoundary = unresolvedBoundary ? deriveBoundarySchema({
      ...candidate, boundary: boundaryOf([], boundaryItems(candidate.boundary, 'outputs')),
    }, localResolve).schema : undefined
    def.schema = derived.schema ?? {
      ...probe,
      type: `#${id}`,
      displayName: candidate.name,
      body: [
        ...def.raw['inputs'].map((slot: Mutable) => ({
          kind: 'input' as const,
          id: slot['id'],
          type: importedSlotType(slot['type']),
          optional: true,
        })),
        ...def.raw['outputs'].map((slot: Mutable) => ({
          kind: 'output' as const,
          id: slot['id'],
          type: (outputBoundary && outputsOf(outputBoundary).find((output) => output.id === slot['id'])?.type) ?? importedSlotType(slot['type']),
        })),
      ],
    }
    if (unresolvedBoundary) {
      diagnostics.push(diag(
        'warning',
        'import',
        'import.subgraphs.boundaryUnresolved',
        `Subgraph ${id}: boundary does not resolve against current node schemas`,
        { refs: [{ graphId: id }] },
      ))
    }
    graphs[id] = candidate
    const view = { ...def.view, nodes: { ...def.view!['nodes'] } }
    delete view.nodes[`n${def.inputNode}`]
    delete view.nodes[`n${def.outputNode}`]
    views[id] = view
    schemas.set(def.schema.type, def.schema)
    visiting.delete(id)
    done.add(id)
  }
  for (const id of definitions.keys()) {
    visit(id, 0)
    if (diagnostics.some((item) => item.severity === 'error')) break
  }
  if (diagnostics.some((item) => item.severity === 'error')) return { diagnostics }
  const doc = translate(root)
  if (!doc) return { diagnostics }
  const occurrenceTopologies = { ...doc.occurrenceTopologies }
  const retainTopologies = (graph: GraphDef, path: readonly NodeId[]): void => {
    for (const topology of definitionTopologies.get(graph.id) ?? []) {
      const owner = { ...topology.owner, instancePath: [...path, ...topology.owner.instancePath] }
      occurrenceTopologies[occurrenceKey(owner)] = { ...topology, owner }
    }
    for (const node of Object.values(graph.nodes)) {
      if (!node.type.startsWith('#')) continue
      const child = doc.graphs[node.type.slice(1)]
      if (child) retainTopologies(child, [...path, node.id])
    }
  }
  retainTopologies(doc.graphs[doc.root]!, [])
  const result = { ...doc, view: { ...doc.view, graphs: { ...views, ...doc.view.graphs } },
    ...(Object.keys(occurrenceTopologies).length > 0 ? { occurrenceTopologies } : {}),
    ext: { ...doc.ext, 'importer.litegraphDefinitions': input['definitions']! } }
  diagnostics.push(...validateDocumentShape(result as unknown as JsonObject), ...checkDocument(result))
  if (diagnostics.some((item) => item.severity === 'error')) return { diagnostics }
  const owned = ownJson(result)
  if (!owned.ok) return { diagnostics: [...diagnostics, diag('error', 'import', 'import.subgraphs.invalid', owned.reason)] }
  return { document: owned.value as unknown as WorkflowDocument, diagnostics }
}
