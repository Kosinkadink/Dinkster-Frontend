/**
 * Core command set. Every UI edit goes through one of these; extensions
 * register additional commands through the same registry.
 *
 * Design rules:
 * - Params are plain JSON, validated structurally here (bad params reject
 *   with diagnostics, never throw).
 * - Deterministic: new ids come from the graph def's allocation cursors
 *   (nextOrdinal solo, actorCursors[actor] in shared sessions - see
 *   alloc.ts), never from randomness or time.
 * - Commands are schema-blind except where schema controls document shape.
 *   Other commands enforce STRUCTURAL rules (endpoints exist, one driver per
 *   input). Type compatibility is advisory UI/diagnostic territory
 *   (schema/type-relations.ts) so documents never become uneditable when dynamic
 *   types drift.
 * - Each command records the minimal patch set; cascades (removing a node
 *   removes its links/net references/view state) are part of the same
 *   transaction so undo restores everything atomically.
 */

import { canonicalJson } from '../compile/hash.js'
import { partnerGenerationTypes } from '../extensions/partner-generation.js'
import { type Diagnostic, type DiagnosticRef } from '../diagnostics.js'
import { PREVIEW_MODES, regionContractShapeProblems, type ControllerMode, type GraphDef, type LinkData, type NodeMode, type PreviewMode, type RegionContract, type WorkflowDocument } from '../format/document.js'
import { importCompletionCommand } from '../format/import-litegraph.js'
import { NET_VIEWS_EXT_KEY, removeNetViewPositions, updateNetViewPositions, type NetViewGeometry, type NetViewPosition } from '../format/net-views.js'
import { allRowsOf, canonicalTypeIdOf, inputsOf, isImageAssetInput, type NodeSchema } from '../schema/model.js'
import type { SchemaResolver } from '../schema/derive-boundary.js'
import { buildGraphConnectivity, elabInputsOf, elaborateInterface, inGoneMember, valueKeyOf } from '../schema/elaborate.js'
import type { Json, JsonObject, OccurrenceTopology } from '../format/document.js'
import { validateOccurrenceTopologyShape } from '../format/validate.js'
import { groupAllocationFloor } from '../group-alloc.js'
import { belongsToGroup } from '../group-membership.js'
import { asNodeId, asPortId, isPortEndpoint, isRerouteRef, isWidgetTapRef, occurrenceKey, sameEndpoint, samePortRef, type LinkEndpoint, type PortRef } from '../ids.js'
import { graphAtInstancePath, subgraphDefIdOf } from '../invariants.js'
import { allocateOne, graphAllocator } from './alloc.js'
import { buildRerouteIndex, rerouteBoundaryInput, rerouteDriverOf, traceEndpointAll, wouldCreateRerouteCycle, wouldCreateTapCycle } from '../reroute.js'
import { createTransactionBuilder, executeCommand, type CommandDefinition, type CommandExecutionContext, type TransactionBuilder } from './contract.js'
import { BOUNDARY_COMMANDS } from './boundary-commands.js'
import { applyModelProfile } from './model-profiles.js'
import { SUBGRAPH_COMMANDS } from './subgraph-commands.js'
import { DYNAMIC_COMMANDS } from './dynamic-commands.js'
import { MEMBER_COMMANDS } from './member-commands.js'
import { REPLACE_COMMANDS } from './replace-commands.js'
import { JOIN_COMMANDS } from './join-commands.js'
import { CLIPBOARD_COMMANDS } from '../clipboard.js'
import { EXPOSED_COMMANDS } from './exposed-commands.js'
import { EXPOSED_PREVIEW_COMMANDS } from './exposed-preview-commands.js'
import { APP_LAYOUT_COMMANDS } from './app-layout-commands.js'
import { OCCURRENCE_LINK_COMMANDS } from './occurrence-link-commands.js'
import { occurrenceBoundaryTargets } from '../compile/effective-topology.js'
import { pruneNetDisplayState, removeAuthoredNetViews, removeDefinitionLink, removeDriver, removeNet, removeNetDeliverySuppressions } from './occurrence-cleanup.js'
import { spliceDiff, transformSplice } from './text-splice.js'
import { registeredExtensionCommands } from '../extensions/commands/registry.js'
import {
  commandError as err,
  commandSchemaOf,
  ensureCommandViewGraph as ensureViewGraph,
  isCommandObject as isObj,
  isCompleteAssetRef,
  schemaResolverForCommand,
} from './command-support.js'
import { boundaryItems, listCountAnswerKey, mapBoundaryItems, withBoundaryItems, type BoundaryBinding } from '../format/document.js'
import { documentNodeResolver, documentPrimitiveResolver } from '../compile/compile.js'
import { occurrenceTypeSolver, solveOccurrenceTypes } from '../compile/occurrence-solve.js'
import { primitiveOf } from '../primitive.js'
import { solveGraphTypes } from '../schema/solve.js'
import { typesCompatible } from '../schema/type-relations.js'

// Finite only (CO2): NaN/Infinity are not JSON and would poison geometry.
const isVec2 = (v: Json | undefined): v is JsonObject & { x: number; y: number } =>
  isObj(v) && Number.isFinite(v.x) && Number.isFinite(v.y)

interface PortRefJson extends JsonObject {
  readonly node: string
  readonly port: string
}
const isPortRef = (v: Json | undefined): v is PortRefJson =>
  isObj(v) &&
  typeof v.node === 'string' &&
  typeof v.port === 'string'

interface RerouteRefJson extends JsonObject {
  readonly reroute: string
}
const isRerouteRefJson = (v: Json | undefined): v is RerouteRefJson =>
  isObj(v) && typeof v.reroute === 'string'

interface WidgetTapRefJson extends JsonObject {
  readonly node: string
  readonly tap: string
}
const isWidgetTapRefJson = (v: Json | undefined): v is WidgetTapRefJson =>
  isObj(v) && typeof v.node === 'string' && typeof v.tap === 'string'

type EndpointJson = PortRefJson | RerouteRefJson | WidgetTapRefJson

/** A link endpoint in params: a PortRef, `{reroute}`, or `{node, tap}` reference. */
const isEndpoint = (v: Json | undefined): v is EndpointJson =>
  isRerouteRefJson(v) || isWidgetTapRefJson(v) || isPortRef(v)

const endpointRefs = (
  graphId: string,
  e: LinkEndpoint | EndpointJson,
  direction: 'input' | 'output',
): readonly DiagnosticRef[] => {
  if ('node' in e && 'tap' in e && typeof e.node === 'string' && typeof e.tap === 'string') {
    return [{ graphId, nodeId: e.node, portId: e.tap, valueKey: e.tap, direction: 'output' }]
  }
  if ('node' in e && 'port' in e && typeof e.node === 'string' && typeof e.port === 'string') {
    return [{ graphId, nodeId: e.node, portId: e.port, direction }]
  }
  return []
}

/** Validate an endpoint against the graph; returns an error diagnostic or undefined. */
function endpointError(
  def: GraphDef,
  graphId: string,
  e: EndpointJson,
  direction: 'input' | 'output',
  what: string,
): Diagnostic | undefined {
  if (isRerouteRefJson(e)) {
    if (!def.reroutes[e.reroute]) return err('reroute.missing', `${what}: unknown reroute '${e.reroute}'`)
    return undefined
  }
  if (isWidgetTapRefJson(e)) {
    if (!def.nodes[e.node]) return err('node.missing', `${what}: unknown node '${e.node}'`, endpointRefs(graphId, e, 'output'))
    return undefined
  }
  if (!def.nodes[e.node]) return err('node.missing', `${what}: unknown node '${e.node}'`, endpointRefs(graphId, e, direction))
  return undefined
}

/** Normalize a params port ref to the document shape (drops stray fields). */
const toPortRef = (e: PortRefJson): PortRef => ({
  node: asNodeId(e.node),
  port: asPortId(e.port),
})

/** Normalize a params endpoint to the document shape (drops stray fields). */
function toEndpoint(e: EndpointJson): LinkEndpoint {
  if (isRerouteRefJson(e)) return { reroute: e.reroute } as LinkEndpoint
  if (isWidgetTapRefJson(e)) return { node: asNodeId(e.node), tap: asPortId(e.tap) }
  return toPortRef(e)
}

function graphOf(doc: WorkflowDocument, graphId: Json | undefined): GraphDef | undefined {
  return typeof graphId === 'string' ? doc.graphs[graphId] : undefined
}

function regionFromJson(value: Json | undefined): RegionContract | undefined {
  if (!isObj(value) || regionContractShapeProblems(value).length > 0) return undefined
  const region = value as unknown as RegionContract
  return {
    kind: region.kind,
    ...(region.countPort !== undefined ? { countPort: region.countPort } : {}),
    ...(region.untilOutput !== undefined ? { untilOutput: region.untilOutput } : {}),
    ...(region.elementPorts !== undefined ? { elementPorts: [...region.elementPorts] } : {}),
    ...(region.statePorts !== undefined ? { statePorts: [...region.statePorts] } : {}),
    ...(region.outputRoles !== undefined ? { outputRoles: structuredClone(region.outputRoles) } : {}),
    ...(region.binding !== undefined ? { binding: region.binding } : {}),
    ...(region.cachePolicy !== undefined ? { cachePolicy: region.cachePolicy } : {}),
    ...(region.executionTarget !== undefined ? { executionTarget: region.executionTarget } : {}),
  }
}

function regionNode(doc: WorkflowDocument, params: JsonObject, command: string): { graphId: string; nodeId: string; region: RegionContract } | readonly Diagnostic[] {
  const def = graphOf(doc, params.graphId)
  if (!def) return [err('graph.missing', `${command}: unknown graph '${String(params.graphId)}'`)]
  if (typeof params.nodeId !== 'string') return [err('params.invalid', `${command}: nodeId must be a string`)]
  const node = def.nodes[params.nodeId]
  if (!node) return [err('node.missing', `${command}: unknown node '${params.nodeId}'`)]
  if (!node.region) return [err('region.missing', `${command}: node '${params.nodeId}' is not a region occurrence`)]
  return { graphId: params.graphId as string, nodeId: params.nodeId, region: node.region }
}

// ---------------------------------------------------------------------------
// node.add {graphId, type, position, values?, dynamic?, title?, region?, virtual?}
// ---------------------------------------------------------------------------

const nodeAdd: CommandDefinition = {
  id: 'node.add',
  run(doc, params, tx, context) {
    if (!isObj(params)) return [err('params.invalid', 'node.add: params must be an object')]
    const def = graphOf(doc, params.graphId)
    if (!def) return [err('graph.missing', `node.add: unknown graph '${String(params.graphId)}'`)]
    if (typeof params.type !== 'string' || params.type.length === 0)
      return [err('params.invalid', 'node.add: type must be a non-empty string')]
    if (!isVec2(params.position)) return [err('params.invalid', 'node.add: position must be {x,y}')]
    if (params.type.startsWith('#') && !doc.graphs[params.type.slice(1)])
      return [err('subgraph.missing', `node.add: unknown subgraph definition '${params.type}'`)]
    const region = params.region === undefined ? undefined : regionFromJson(params.region)
    if (params.region !== undefined && region === undefined)
      return [err('params.invalid', 'node.add: region must be a structurally valid region contract')]

    const graphId = params.graphId as string
    const id = allocateOne(tx, graphId, def, 'n')
    // A queued wire insertion names this node in the rest of its batch. If
    // another edit took that ID, refuse rather than wiring the other node.
    if (params.expectedId !== undefined && params.expectedId !== id)
      return [err('params.invalid', 'node.add: the predicted node ID is no longer available')]
    if (params.repeatWiring !== undefined) {
      const path = params.instancePath
      if (!region || !isObj(params.repeatWiring) || !Array.isArray(path) || !path.every(part => typeof part === 'string') ||
          graphAtInstancePath(doc, path)?.id !== graphId)
        return [err('params.invalid', 'node.add: repeat wiring requires a concrete loop occurrence')]
      const owner = { instancePath: path.map(asNodeId), node: asNodeId(id) }
      const topology = { ...params.repeatWiring, owner, bodyGraph: subgraphDefIdOf(params.type) } as unknown as OccurrenceTopology
      const problems = validateOccurrenceTopologyShape(topology)
      if (problems.length) return problems
      if (Object.values(topology.links).some(link => link.from.kind !== 'body' || link.to.kind !== 'body') ||
          topology.suppressedDeliveries?.some(item => item.kind === 'projectedLeg'))
        return [err('params.invalid', 'node.add: repeat wiring must be internal to the body')]
      if (!doc.occurrenceTopologies) tx.set(['occurrenceTopologies'], {})
      tx.set(['occurrenceTopologies', occurrenceKey(owner)], topology as unknown as Json)
    }
    const source = params.type.startsWith('#') && typeof params.profileType === 'string' ? params.profileType : undefined
    const profiles = context.kind === 'initial' ? context.schemaResolverFor?.(doc)(source ?? params.type)?.modelProfiles : undefined
    const protectedKeys = Array.isArray(params.explicitValues) ? params.explicitValues : []
    const exposed = source ? boundaryItems(doc.graphs[params.type.slice(1)]?.boundary, 'inputs') : undefined
    const eligible = profiles && [...new Set(profiles.flatMap(profile => Object.keys(profile.defaults)))].filter(key =>
      !protectedKeys.includes(key) && (!exposed || exposed.some(item => item.promoted && item.id === key)))
    tx.set(['graphs', graphId, 'nodes', id], {
      id,
      type: params.type,
      ...(eligible?.length || source ? { modelProfile: { eligible: eligible ?? [], ...(source ? { source } : {}) } } : {}),
      values: isObj(params.values) ? params.values : {},
      ...(isObj(params.dynamic) && Object.keys(params.dynamic).length > 0 ? { dynamic: params.dynamic } : {}),
      ...(region !== undefined ? { region } : {}),
      ...(typeof params.title === 'string' ? { title: params.title } : {}),
      ...(params.virtual === true ? { virtual: true } : {}),
    } as unknown as Json)
    ensureViewGraph(tx, graphId)
    tx.set(['view', 'graphs', graphId, 'nodes', id], {
      position: { x: params.position.x, y: params.position.y },
    })
    return []
  },
}

// ---------------------------------------------------------------------------
// region occurrence contract edits
// ---------------------------------------------------------------------------

function removeRegionCountInput(graphId: string, nodeId: string, port: string, tx: TransactionBuilder, context: CommandExecutionContext): readonly Diagnostic[] {
  const def = tx.current.graphs[graphId]!
  const target = { node: asNodeId(nodeId), port: asPortId(port) }
  removeDriver(def, graphId, target, tx)
  for (const [key, topology] of Object.entries(tx.current.occurrenceTopologies ?? {})) {
    for (const [id, link] of Object.entries(topology.links)) {
      if (link.to.kind === 'body'
        ? topology.bodyGraph === graphId && sameEndpoint(link.to.endpoint, target)
        : occurrenceBoundaryTargets(tx.current, link.to, graphId, target))
        tx.remove(['occurrenceTopologies', key, 'links', id])
    }
  }
  for (const item of boundaryItems(def.boundary, 'inputs')) {
    for (const binding of [item.binds, ...(item.alsoBinds ?? [])]) {
      if (binding.kind !== 'port' || binding.node !== nodeId || binding.port !== port) continue
      const diagnostics = executeCommand(BOUNDARY_COMMANDS.find((command) => command.id === 'boundary.unbind')!,
        tx.current, { graphId, side: 'inputs', itemId: item.id, node: nodeId, port }, tx, context)
      if (diagnostics.some((diagnostic) => diagnostic.severity === 'error')) return diagnostics
    }
  }
  return []
}

const regionSetRepeat: CommandDefinition = {
  id: 'region.setRepeat',
  run(doc, params, tx, context) {
    if (!isObj(params) || typeof params.graphId !== 'string' || typeof params.nodeId !== 'string' ||
        typeof params.enabled !== 'boolean' || (params.elementPorts !== undefined &&
          (!Array.isArray(params.elementPorts) || params.elementPorts.some((id) => typeof id !== 'string'))))
      return [err('params.invalid', 'region.setRepeat: expected graphId, nodeId, enabled and optional elementPorts')]
    const node = doc.graphs[params.graphId]?.nodes[params.nodeId]
    const bodyId = node && subgraphDefIdOf(node.type)
    const body = bodyId === undefined ? undefined : doc.graphs[bodyId]
    if (!node || !body) return [err('subgraph.missing', 'Repeat requires a subgraph node')]
    const { graphId, nodeId } = params
    if (params.enabled) {
      if (node.region !== undefined) return []
      const elementPorts = [...new Set(params.elementPorts as string[] | undefined ?? [])]
      const resolve = schemaResolverForCommand(doc, context)
      const schema = resolve && documentNodeResolver(doc, resolve)(graphId, node)
      const inputs = new Set(schema === undefined
        ? boundaryItems(body.boundary, 'inputs').filter((item) => item.binds.kind !== 'construct').map((item) => String(item.id))
        : elabInputsOf(elaborateInterface(schema, node, buildGraphConnectivity(doc.graphs[graphId]!)(node.id), { promoteGhosts: false }))
          .filter((input) => input.apiName !== undefined).map((input) => input.address.port))
      if (elementPorts.some((id) => !inputs.has(id)))
        return [err('boundary.itemMissing', 'Repeat each item inputs must be entering pins')]
      tx.set(['graphs', graphId, 'nodes', nodeId, 'region'], { kind: 'repeat',
        ...(elementPorts.length > 0 ? { elementPorts } : { countPort: '$times' }),
      })
      if (node.values.$times === undefined) tx.set(['graphs', graphId, 'nodes', nodeId, 'values', '$times'], 2)
      return []
    }
    if (node.region === undefined) return []
    const bodyInputs = new Set(boundaryItems(body.boundary, 'inputs').map((item) => String(item.id)))
    const countPorts = new Set([
      ...(node.region.countPort === undefined ? [] : [node.region.countPort]),
      '$times',
    ])
    for (const port of countPorts) {
      if (bodyInputs.has(port)) continue
      const diagnostics = removeRegionCountInput(graphId, nodeId, port, tx, context)
      if (diagnostics.some((diagnostic) => diagnostic.severity === 'error')) return diagnostics
      if (node.values[port] !== undefined) tx.remove(['graphs', graphId, 'nodes', nodeId, 'values', port])
    }
    for (const [key, topology] of Object.entries(tx.current.occurrenceTopologies ?? {})) {
      let parent = doc.graphs[doc.root]
      for (const hop of topology.owner.instancePath) {
        const childId = parent?.nodes[hop] && subgraphDefIdOf(parent.nodes[hop]!.type)
        parent = childId === undefined ? undefined : doc.graphs[childId]
      }
      if (parent?.id !== graphId || topology.owner.node !== nodeId) continue
      for (const [id, link] of Object.entries(topology.links)) {
        if (link.to.kind === 'body' && isPortEndpoint(link.to.endpoint) &&
            link.to.endpoint.node === '$region' && link.to.endpoint.port === 'until')
          tx.remove(['occurrenceTopologies', key, 'links', id])
      }
    }
    tx.remove(['graphs', graphId, 'nodes', nodeId, 'region'])
    return []
  },
}

const regionSetCarriedPair: CommandDefinition = {
  id: 'region.setCarriedPair',
  run(doc, params, tx, context) {
    if (!isObj(params) || typeof params.inputId !== 'string' || typeof params.carried !== 'boolean' ||
        (typeof params.outputId !== 'string' && !(params.carried && isPortRef(params.from))))
      return [err('params.invalid', 'region.setCarriedPair: expected inputId, carried and outputId or from')]
    const found = regionNode(doc, params, 'region.setCarriedPair')
    if (Array.isArray(found)) return found
    const { graphId, nodeId, region } = found as { graphId: string; nodeId: string; region: RegionContract }
    const node = doc.graphs[graphId]!.nodes[nodeId]!
    const childId = subgraphDefIdOf(node.type)
    const child = childId === undefined ? undefined : doc.graphs[childId]
    const input = boundaryItems(child?.boundary, 'inputs').find((item) => item.id === params.inputId)
    if (!input || !child) return [err('boundary.itemMissing', 'Carry to next round requires an entering pin')]
    if (params.carried && region.elementPorts?.includes(params.inputId))
      return [err('region.eachItemCannotCarry', 'An each item pin cannot carry a value to the next round')]
    let outputId = params.outputId
    if (params.carried && isPortRef(params.from)) {
      const from = params.from
      const outputs = boundaryItems(child.boundary, 'outputs')
      const paired = outputs.find((item) => {
        const role = region.outputRoles?.[item.id]
        return role?.kind === 'state' && role.statePort === params.inputId
      })
      const matches = outputs.filter((item) => item.binds.kind === 'port' &&
        item.binds.node === from.node && item.binds.port === from.port && item.id !== region.untilOutput)
      const last = matches.filter((item) => region.outputRoles?.[item.id]?.kind === 'last')
      const reuse = paired ?? (matches.length === 1 ? matches[0] : last.length === 1 ? last[0] : undefined)
      const diagnostics = executeCommand(BOUNDARY_COMMANDS.find((command) =>
        command.id === (reuse === undefined ? 'boundary.addItem' : 'boundary.setBinding'))!, tx.current, {
        graphId: child.id, side: 'outputs', node: from.node, port: from.port,
        ...(reuse === undefined ? { displayName: input.displayName ?? input.id } : { itemId: reuse.id }),
      }, tx, context)
      if (diagnostics.some((diagnostic) => diagnostic.severity === 'error')) return diagnostics
      outputId = reuse?.id ?? boundaryItems(tx.current.graphs[child.id]?.boundary, 'outputs').at(-1)!.id
    }
    const output = boundaryItems(tx.current.graphs[child.id]?.boundary, 'outputs').find((item) => item.id === outputId)
    if (!output) return [err('boundary.itemMissing', 'Carry to next round requires a leaving pin')]
    if (params.carried && region.untilOutput === outputId)
      return [err('region.untilCannotCarry', 'The until pin cannot carry a value to the next round')]
    const states = new Set(region.statePorts ?? [])
    const roles = { ...(region.outputRoles ?? {}) }
    // Replacing a pair leaves its old right pin as a last-value output.
    for (const [id, role] of Object.entries(roles)) {
      if (role.kind === 'state' && (role.statePort === params.inputId || id === outputId)) {
        states.delete(role.statePort)
        roles[id] = { kind: 'last' }
      }
    }
    if (params.carried) {
      states.add(params.inputId)
      roles[output.id] = { kind: 'state', statePort: params.inputId }
    } else roles[output.id] = { kind: 'last' }
    const next = { ...region, outputRoles: roles } as Record<string, Json>
    if (states.size > 0) next.statePorts = [...states]
    else delete next.statePorts
    tx.set(['graphs', graphId, 'nodes', nodeId, 'region'], next)
    return []
  },
}

const regionSetPortRole: CommandDefinition = {
  id: 'region.setPortRole',
  run(doc, params, tx, context) {
    if (!isObj(params) || params.side !== 'input' || typeof params.portId !== 'string' || params.portId.length === 0)
      return [err('params.invalid', "region.setPortRole: params must be {graphId, nodeId, side:'input', portId, role}")]
    const found = regionNode(doc, params, 'region.setPortRole')
    if (Array.isArray(found)) return found
    const { graphId, nodeId, region } = found as { graphId: string; nodeId: string; region: RegionContract }
    if (params.role !== 'element' && params.role !== 'state' && params.role !== 'broadcast')
      return [err('params.invalid', "region.setPortRole: input role must be 'element', 'state', or 'broadcast'")]
    const elements = (region.elementPorts ?? []).filter((id) => id !== params.portId)
    const states = (region.statePorts ?? []).filter((id) => id !== params.portId)
    if (params.role === 'element') elements.push(params.portId)
    if (params.role === 'state') states.push(params.portId)
    const outputRoles = { ...(region.outputRoles ?? {}) }
    if (params.role !== 'state') {
      for (const [outputId, role] of Object.entries(outputRoles)) {
        if (role.kind === 'state' && role.statePort === params.portId) delete outputRoles[outputId]
      }
    }
    const next = {
      ...region,
      ...(elements.length > 0 ? { elementPorts: elements } : {}),
      ...(states.length > 0 ? { statePorts: states } : {}),
      ...(Object.keys(outputRoles).length > 0 ? { outputRoles } : {}),
    } as Record<string, unknown>
    if (elements.length === 0) delete next.elementPorts
    if (states.length === 0) delete next.statePorts
    if (Object.keys(outputRoles).length === 0) delete next.outputRoles
    if (elements.length > 0 && region.countPort !== undefined) {
      const diagnostics = removeRegionCountInput(graphId, nodeId, region.countPort, tx, context)
      if (diagnostics.some((diagnostic) => diagnostic.severity === 'error')) return diagnostics
      delete next.countPort
    } else if (elements.length === 0 && region.countPort === undefined) {
      next.countPort = '$times'
    }
    tx.set(['graphs', graphId, 'nodes', nodeId, 'region'], next as Json)
    if (params.role === 'element' || params.role === 'broadcast') {
      const resolve = schemaResolverForCommand(tx.current, context)
      if (resolve !== undefined) {
        const instancePath = Array.isArray(params.instancePath)
          ? params.instancePath.filter((id): id is string => typeof id === 'string').map(asNodeId) : []
        const solved = occurrenceTypeSolver(tx.current, resolve).solve(graphId, instancePath)
        const node = tx.current.graphs[graphId]!.nodes[nodeId]!
        const schema = documentNodeResolver(tx.current, resolve)(graphId, node, instancePath)
        const slot = schema === undefined ? undefined : allRowsOf(schema.body).find((row) => row.kind === 'typeChoice' && row.id === params.portId)
        if (solved !== undefined && slot?.kind === 'typeChoice' && slot.variants !== undefined) {
          const incoming = traceEndpointAll(solved.graph, { node: asNodeId(nodeId), tap: asPortId(params.portId) }, buildRerouteIndex(solved.graph)).flatMap((trace) => {
            const type = trace.kind === 'output' ? solved.result.portTypeOf(trace.ref.node, 'output', trace.ref.port)
              : trace.kind === 'tapValue' && (trace.node !== nodeId || trace.input !== params.portId)
                ? solved.result.portTypeOf(trace.node, 'input', trace.input) : undefined
            return type === undefined ? [] : [type]
          })
          incoming.push(...solved.projectedInputs.filter((input) => input.to.node === nodeId && input.to.port === params.portId).map((input) => input.type))
          if (incoming.length > 0 && incoming.every((type) => {
            const id = canonicalTypeIdOf(type)
            return id !== undefined && !id.includes('*')
          })) {
            const matches = slot.variants.filter((variant) => incoming.every((type) => typesCompatible(type, variant.type)))
            if (matches.length === 1) tx.set(['graphs', graphId, 'nodes', nodeId, 'dynamic', params.portId, 'selected'], matches[0]!.key)
          }
        }
      }
    }
    if (params.role === 'broadcast' && region.elementPorts?.includes(params.portId)) {
      const resolve = schemaResolverForCommand(tx.current, context)
      if (resolve !== undefined) {
        const resolveNode = documentNodeResolver(tx.current, resolve)
        const solved = solveGraphTypes(tx.current.graphs[graphId]!, resolve, { resolveNode: (node) => resolveNode(graphId, node) })
        if (solved.diagnostics.some((diagnostic) => diagnostic.code === 'solve.listIntoScalar' &&
            diagnostic.refs?.some((ref) => ref.nodeId === nodeId && ref.portId === params.portId))) {
          return [err('region.listNeedsEachItem', 'Cannot use the same value every time: a list is wired here, so this input repeats for each item.')]
        }
      }
    }
    return []
  },
}

const regionSetOutputRole: CommandDefinition = {
  id: 'region.setOutputRole',
  run(doc, params, tx) {
    if (!isObj(params) || typeof params.outputId !== 'string' || params.outputId.length === 0 ||
        (params.role !== 'gather' && params.role !== 'compact' && params.role !== 'state' && params.role !== 'flatten' && params.role !== 'last')) {
      return [err('params.invalid', "region.setOutputRole: params must be {graphId, nodeId, outputId, role:'gather'|'compact'|'state'|'flatten'|'last', statePort?}")]
    }
    if (params.role === 'state' && (typeof params.statePort !== 'string' || params.statePort.length === 0)) {
      return [err('params.invalid', 'region.setOutputRole: state role requires a non-empty statePort')]
    }
    if (params.role !== 'state' && params.statePort !== undefined) {
      return [err('params.invalid', `region.setOutputRole: ${params.role} role does not accept statePort`)]
    }
    const found = regionNode(doc, params, 'region.setOutputRole')
    if (Array.isArray(found)) return found
    const { graphId, nodeId, region } = found as { graphId: string; nodeId: string; region: RegionContract }
    let outputRoles = { ...(region.outputRoles ?? {}) }
    delete outputRoles[params.outputId]
    if (params.role === 'state') {
      for (const [outputId, role] of Object.entries(outputRoles)) {
        if (role.kind === 'state' && role.statePort === params.statePort) delete outputRoles[outputId]
      }
      outputRoles = { ...outputRoles, [params.outputId]: { kind: 'state', statePort: params.statePort as string } }
    } else if (params.role === 'compact' || params.role === 'flatten' || params.role === 'last') {
      outputRoles = { ...outputRoles, [params.outputId]: { kind: params.role } }
    }
    const next = { ...region } as Record<string, unknown>
    const previous = region.outputRoles?.[params.outputId]
    if (previous?.kind === 'state' && params.role !== 'state') {
      const states = (region.statePorts ?? []).filter((port) => port !== previous.statePort)
      if (states.length > 0) next.statePorts = states
      else delete next.statePorts
    }
    if (Object.keys(outputRoles).length > 0) next.outputRoles = outputRoles
    else delete next.outputRoles
    tx.set(['graphs', graphId, 'nodes', nodeId, 'region'], next as Json)
    return []
  },
}

const regionSetBinding: CommandDefinition = {
  id: 'region.setBinding',
  run(doc, params, tx) {
    if (!isObj(params) || (params.binding !== 'zip' && params.binding !== 'cross' && params.binding !== 'broadcast'))
      return [err('params.invalid', "region.setBinding: params must be {graphId, nodeId, binding:'zip'|'cross'|'broadcast'}")]
    const found = regionNode(doc, params, 'region.setBinding')
    if (Array.isArray(found)) return found
    const { graphId, nodeId, region } = found as { graphId: string; nodeId: string; region: RegionContract }
    const next = { ...region } as Record<string, unknown>
    if (params.binding === 'zip') delete next.binding
    else next.binding = params.binding
    tx.set(['graphs', graphId, 'nodes', nodeId, 'region'], next as Json)
    return []
  },
}

// ---------------------------------------------------------------------------
// node.remove {graphId, nodeIds: string[]}  (cascades links/nets/view/boundary)
// ---------------------------------------------------------------------------

/**
 * Shared cascade used by node.remove and graph.deleteItems. Callers validate
 * existence first; this records the patch set: explicit links, links touching
 * removed nodes, whole nets whose source node is removed, pruned net sinks
 * (explicit + on removed nodes), boundary bindings, then the nodes and their
 * view state. One transaction, so undo restores everything atomically.
 */
function deleteCascade(
  doc: WorkflowDocument,
  def: GraphDef,
  graphId: string,
  nodeIds: readonly string[],
  linkIds: readonly string[],
  netSinks: readonly PortRefJson[],
  rerouteIds: readonly string[],
  tx: TransactionBuilder,
): void {
  const removed = new Set(nodeIds)
  const removedReroutes = new Set(rerouteIds)

  // Links: explicitly requested + any with an endpoint on a removed
  // node/reroute.
  const touchesRemoved = (e: LinkEndpoint): boolean => {
    if (isRerouteRef(e)) return removedReroutes.has(e.reroute)
    return removed.has(e.node)
  }
  for (const [key, topology] of Object.entries(tx.current.occurrenceTopologies ?? {})) {
    let parent = doc.graphs[doc.root]
    let ownerRemoved = false
    for (const id of [...topology.owner.instancePath, topology.owner.node]) {
      if (parent?.id === graphId && removed.has(id)) {
        ownerRemoved = true
        break
      }
      const node = parent?.nodes[id]
      const childId = node && subgraphDefIdOf(node.type)
      parent = childId === undefined ? undefined : doc.graphs[childId]
    }
    if (ownerRemoved) {
      tx.remove(['occurrenceTopologies', key])
      if (tx.current.view.occurrenceReroutes?.[key] !== undefined) tx.remove(['view', 'occurrenceReroutes', key])
      continue
    }
    for (const [id, link] of Object.entries(topology.links)) {
      if ([link.from, link.to].some((endpoint) => endpoint.kind === 'body'
        ? topology.bodyGraph === graphId && touchesRemoved(endpoint.endpoint)
        : endpoint.route.some((leg) => leg.graph === graphId && (
          leg.binding.node !== undefined && removed.has(leg.binding.node) ||
          leg.binding.viaReroute !== undefined && removedReroutes.has(leg.binding.viaReroute)
        )))) tx.remove(['occurrenceTopologies', key, 'links', id])
    }
  }
  const dropLinks = new Set(linkIds)
  for (const [linkId, link] of Object.entries(def.links)) {
    if (touchesRemoved(link.from) || touchesRemoved(link.to)) dropLinks.add(linkId)
  }
  for (const linkId of dropLinks) removeDefinitionLink(graphId, linkId, tx)

  // The reroutes themselves + their view state.
  for (const id of rerouteIds) {
    tx.remove(['graphs', graphId, 'reroutes', id])
    if (doc.view.graphs[graphId]?.reroutes?.[id]) {
      tx.remove(['view', 'graphs', graphId, 'reroutes', id])
    }
  }

  // Nets: drop the whole net if its source is removed, else prune sinks.
  const sinkGone = (s: PortRef): boolean =>
    removed.has(s.node) || netSinks.some((p) => samePortRef(toPortRef(p), s))
  for (const [netId, net] of Object.entries(def.nets)) {
    if (removed.has(net.source.node)) {
      removeNetDeliverySuppressions(graphId, netId, undefined, tx)
      tx.remove(['graphs', graphId, 'nets', netId])
      removeAuthoredNetViews(tx, (position) =>
        position.graphId === graphId && position.netId === netId,
      )
      pruneNetDisplayState(graphId, netId, tx)
    } else {
      const kept = net.sinks.filter((s) => !sinkGone(s))
      if (kept.length !== net.sinks.length) {
        const removedSinks = net.sinks.filter((sink) => !kept.some((entry) => samePortRef(entry, sink)))
        removeNetDeliverySuppressions(graphId, netId, removedSinks, tx)
        tx.set(['graphs', graphId, 'nets', netId, 'sinks'], kept as unknown as Json)
        removeAuthoredNetViews(tx, (position) =>
          position.graphId === graphId && position.netId === netId && position.role === 'sink' &&
          removedSinks.some((sink) => samePortRef(position.to, sink)),
        )
      }
    }
  }
  // Boundary rows keep their identities and bindings so containing rows do
  // not disappear or retarget. Derivation presents a removed target as inert.
  for (const [key, topology] of Object.entries(tx.current.occurrenceTopologies ?? {})) {
    const suppressions = topology.suppressedDeliveries ?? []
    const kept = suppressions.filter((suppression) => suppression.kind !== 'projectedLeg' ||
      !suppression.route.some((leg) => leg.graph === graphId && leg.binding.node !== undefined && removed.has(leg.binding.node)))
    if (kept.length === suppressions.length) continue
    if (kept.length === 0) tx.remove(['occurrenceTopologies', key, 'suppressedDeliveries'])
    else tx.set(['occurrenceTopologies', key, 'suppressedDeliveries'], kept as unknown as Json)
  }
  // The nodes themselves + their view state.
  for (const id of nodeIds) {
    tx.remove(['graphs', graphId, 'nodes', id])
    if (doc.view.graphs[graphId]?.nodes[id]) {
      tx.remove(['view', 'graphs', graphId, 'nodes', id])
    }
  }
}

const nodeRemove: CommandDefinition = {
  id: 'node.remove',
  run(doc, params, tx) {
    if (!isObj(params) || !Array.isArray(params.nodeIds))
      return [err('params.invalid', 'node.remove: params must be {graphId, nodeIds[]}')]
    const def = graphOf(doc, params.graphId)
    if (!def) return [err('graph.missing', `node.remove: unknown graph '${String(params.graphId)}'`)]
    const graphId = params.graphId as string
    const ids = params.nodeIds.filter((n): n is string => typeof n === 'string')
    const missing = ids.filter((id) => !def.nodes[id])
    if (missing.length > 0)
      return [err('node.missing', `node.remove: unknown node(s) ${missing.join(', ')}`)]
    if (params.replacement !== undefined) {
      const replacement = params.replacement
      if (!isObj(replacement) || typeof replacement.nodeId !== 'string' || !def.nodes[replacement.nodeId] ||
          ids.includes(replacement.nodeId) || !Array.isArray(replacement.mappings) || !replacement.mappings.every((mapping) =>
            isObj(mapping) && typeof mapping.node === 'string' && ids.includes(mapping.node) && typeof mapping.port === 'string' &&
            typeof mapping.target === 'string' && (mapping.direction === 'input' || mapping.direction === 'output')))
        return [err('params.invalid', 'node.remove: replacement must identify an existing surviving node and input/output mappings')]
      const mappings = replacement.mappings as readonly (JsonObject & { node: string; port: string; target: string; direction: string })[]
      if (replacement.remoteMappings !== undefined) {
        if (!Array.isArray(replacement.remoteMappings) || !replacement.remoteMappings.every((mapping) =>
          isObj(mapping) && typeof mapping.graphId === 'string' && typeof mapping.node === 'string' &&
          doc.graphs[mapping.graphId]?.nodes[mapping.node] !== undefined &&
          !(mapping.graphId === graphId && ids.includes(mapping.node)) && typeof mapping.port === 'string' &&
          typeof mapping.target === 'string' && (mapping.direction === 'input' || mapping.direction === 'output')))
          return [err('params.invalid', 'node.remove: remote mappings must name surviving graph ports')]
        const remote = replacement.remoteMappings as readonly {
          graphId: string; node: string; port: string; target: string; direction: string
        }[]
        // Apply every endpoint against the same graph so input swaps cannot displace a driver.
        for (const id of new Set(remote.map((mapping) => mapping.graphId))) {
          const source = doc.graphs[id]!
          const endpoint = (end: LinkEndpoint, direction: string): LinkEndpoint => {
            if (!isPortEndpoint(end)) return end
            const mapping = remote.find((item) => item.graphId === id && item.node === end.node &&
              item.port === end.port && item.direction === direction)
            return mapping === undefined ? end : { ...end, port: asPortId(mapping.target) }
          }
          for (const [linkId, link] of Object.entries(source.links)) {
            const from = endpoint(link.from, 'output')
            const to = endpoint(link.to, 'input')
            if (from !== link.from) tx.set(['graphs', id, 'links', linkId, 'from'], from as unknown as Json)
            if (to !== link.to) tx.set(['graphs', id, 'links', linkId, 'to'], to as unknown as Json)
          }
          for (const [netId, net] of Object.entries(source.nets)) {
            const from = endpoint(net.source, 'output')
            const sinks = net.sinks.map((sink) => endpoint(sink, 'input'))
            if (from !== net.source) tx.set(['graphs', id, 'nets', netId, 'source'], from as unknown as Json)
            if (sinks.some((sink, index) => sink !== net.sinks[index]))
              tx.set(['graphs', id, 'nets', netId, 'sinks'], sinks as unknown as Json)
          }
        }
      }
      if (replacement.occurrenceMappings !== undefined) {
        if (
          !Array.isArray(replacement.occurrenceMappings) ||
          !replacement.occurrenceMappings.every(
            (mapping) =>
              isObj(mapping) &&
              typeof mapping.owner === 'string' &&
              typeof mapping.node === 'string' &&
              def.nodes[mapping.node] !== undefined &&
              !ids.includes(mapping.node) &&
              typeof mapping.port === 'string' &&
              (mapping.direction === 'input' || mapping.direction === 'output') &&
              (typeof mapping.target === 'string' || mapping.target === null) &&
              doc.occurrenceTopologies?.[mapping.owner]?.bodyGraph === graphId,
          )
        )
          return [err('params.invalid', 'node.remove: remote occurrence mappings must name surviving body ports')]
        const remote = replacement.occurrenceMappings as readonly {
          owner: string
          node: string
          port: string
          target: string | null
          direction: string
        }[]
        for (const key of new Set(remote.map((mapping) => mapping.owner))) {
          const topology = doc.occurrenceTopologies![key]!
          for (const [linkId, link] of Object.entries(topology.links)) {
            const endpointMappings = (['from', 'to'] as const).flatMap((side) => {
              const end = link[side]
              if (end.kind !== 'body' || !isPortEndpoint(end.endpoint)) return []
              const port = end.endpoint
              const mapping = remote.find(
                (item) =>
                  item.owner === key &&
                  item.node === port.node &&
                  item.port === port.port &&
                  item.direction === (side === 'to' ? 'input' : 'output'),
              )
              return mapping === undefined ? [] : [{ side, mapping }]
            })
            if (endpointMappings.some(({ mapping }) => mapping.target === null)) tx.remove(['occurrenceTopologies', key, 'links', linkId])
            else
              for (const { side, mapping } of endpointMappings)
                tx.set(['occurrenceTopologies', key, 'links', linkId, side], {
                  kind: 'body',
                  endpoint: { node: mapping.node, port: mapping.target },
                })
          }
        }
      }
      for (const [key, topology] of Object.entries(doc.occurrenceTopologies ?? {})) {
        for (const [index, suppression] of (topology.suppressedDeliveries ?? []).entries()) {
          const delivery = suppression.kind === 'netSink' && topology.bodyGraph === graphId ? suppression :
            suppression.kind === 'projectedLeg' && suppression.delivery.kind === 'netSink' && suppression.delivery.graph === graphId ?
              suppression.delivery : undefined
          if (delivery === undefined) continue
          const mapping = mappings.find((mapping) => mapping.direction === 'input' &&
            mapping.node === delivery.to.node && mapping.port === delivery.to.port)
          if (mapping === undefined) continue
          const path = ['occurrenceTopologies', key, 'suppressedDeliveries', index,
            ...(suppression.kind === 'projectedLeg' ? ['delivery'] : []), 'to']
          tx.set(path, { node: replacement.nodeId, port: mapping.target })
        }
        if (topology.bodyGraph !== graphId) continue
        for (const [linkId, link] of Object.entries(tx.current.occurrenceTopologies![key]!.links)) {
          if (link.from.kind !== 'body' || link.to.kind !== 'body') continue
          const selected = (end: typeof link.from): boolean => end.kind === 'body' && 'node' in end.endpoint && ids.includes(end.endpoint.node)
          if (!selected(link.from) && !selected(link.to)) continue
          // Internal work disappears with the selection, even if both ports could map.
          if (selected(link.from) && selected(link.to)) {
            tx.remove(['occurrenceTopologies', key, 'links', linkId])
            continue
          }
          const side = selected(link.to) ? 'to' : 'from'
          const endpoint = link[side]
          if (endpoint.kind !== 'body' || !isPortEndpoint(endpoint.endpoint)) continue
          const port = endpoint.endpoint
          const mapping = mappings.find((mapping) => mapping.direction === (side === 'to' ? 'input' : 'output') &&
            mapping.node === port.node && mapping.port === port.port)
          if (mapping === undefined) tx.remove(['occurrenceTopologies', key, 'links', linkId])
          else tx.set(['occurrenceTopologies', key, 'links', linkId, side], {
            kind: 'body', endpoint: { node: replacement.nodeId, port: mapping.target },
          })
        }
      }
    }
    deleteCascade(tx.current, tx.current.graphs[graphId]!, graphId, ids, [], [], [], tx)
    return []
  },
}

// ---------------------------------------------------------------------------
// graph.deleteItems {graphId, nodeIds?, linkIds?, netSinks?: PortRef[],
//                    rerouteIds?}
// Atomic mixed deletion: one undo step for a node+link+net-noodle+reroute
// selection. Reroute deletion here is plain (attached links
// drop with it); reroute.remove is the reconnecting "dissolve" gesture.
// ---------------------------------------------------------------------------

const graphDeleteItems: CommandDefinition = {
  id: 'graph.deleteItems',
  run(doc, params, tx) {
    if (!isObj(params))
      return [err('params.invalid', 'graph.deleteItems: params must be {graphId, nodeIds?, linkIds?, netSinks?, rerouteIds?}')]
    const def = graphOf(doc, params.graphId)
    if (!def) return [err('graph.missing', `graph.deleteItems: unknown graph '${String(params.graphId)}'`)]
    const graphId = params.graphId as string

    const nodeIds = Array.isArray(params.nodeIds)
      ? params.nodeIds.filter((n): n is string => typeof n === 'string')
      : []
    const linkIds = Array.isArray(params.linkIds)
      ? params.linkIds.filter((l): l is string => typeof l === 'string')
      : []
    const netSinks = Array.isArray(params.netSinks) ? params.netSinks.filter(isPortRef) : []
    const rerouteIds = Array.isArray(params.rerouteIds)
      ? params.rerouteIds.filter((r): r is string => typeof r === 'string')
      : []

    const missingReroutes = rerouteIds.filter((id) => !def.reroutes[id])
    if (missingReroutes.length > 0)
      return [err('reroute.missing', `graph.deleteItems: unknown reroute(s) ${missingReroutes.join(', ')}`)]
    const missingNodes = nodeIds.filter((id) => !def.nodes[id])
    if (missingNodes.length > 0)
      return [err('node.missing', `graph.deleteItems: unknown node(s) ${missingNodes.join(', ')}`)]
    const missingLinks = linkIds.filter((id) => !def.links[id])
    if (missingLinks.length > 0)
      return [err('link.missing', `graph.deleteItems: unknown link(s) ${missingLinks.join(', ')}`)]
    const nets = Object.values(def.nets)
    const missingSinks = netSinks.filter(
      (p) => !nets.some((net) => net.sinks.some((s) => samePortRef(s, toPortRef(p)))),
    )
    if (missingSinks.length > 0)
      return [
        err(
          'net.sinkMissing',
          `graph.deleteItems: no net sink feeds ${missingSinks.map((p) => `${p.node}.${p.port}`).join(', ')}`,
        ),
      ]

    deleteCascade(doc, def, graphId, nodeIds, linkIds, netSinks, rerouteIds, tx)
    return []
  },
}

// ---------------------------------------------------------------------------
// node.move {graphId, positions: {nodeId: {x,y}}}  (multi-node: one undo step per drag)
// ---------------------------------------------------------------------------

/** A deliberate move takes precedence over restoration when an open frame closes. */
function keepMovedNeighbour(tx: TransactionBuilder, graphId: string, nodeId: string, position: { x: number; y: number }, boundary = false): void {
  const current = boundary ? tx.current.view.graphs[graphId]?.boundary?.[nodeId as 'inputs' | 'outputs']?.position
    : tx.current.view.graphs[graphId]?.nodes[nodeId]?.position
  if (current?.x === position.x && current.y === position.y) return
  const key = boundary ? 'boundaryNeighbours' : 'neighbours'
  for (const [frameId, view] of Object.entries(tx.current.view.graphs[graphId]?.nodes ?? {})) {
    if ((view.frame?.[key] as Readonly<Record<string, unknown>> | undefined)?.[nodeId] !== undefined)
      tx.remove(['view', 'graphs', graphId, 'nodes', frameId, 'frame', key, nodeId])
  }
}

const nodeMove: CommandDefinition = {
  id: 'node.move',
  run(doc, params, tx) {
    if (!isObj(params) || !isObj(params.positions))
      return [err('params.invalid', 'node.move: params must be {graphId, positions}')]
    const def = graphOf(doc, params.graphId)
    if (!def) return [err('graph.missing', `node.move: unknown graph '${String(params.graphId)}'`)]
    const graphId = params.graphId as string
    ensureViewGraph(tx, graphId)
    for (const [nodeId, pos] of Object.entries(params.positions)) {
      if (!def.nodes[nodeId]) return [err('node.missing', `node.move: unknown node '${nodeId}'`)]
      if (!isVec2(pos)) return [err('params.invalid', `node.move: position for '${nodeId}' must be {x,y}`)]
      keepMovedNeighbour(tx, graphId, nodeId, pos)
      const existing = tx.current.view.graphs[graphId]?.nodes[nodeId]
      if (existing) {
        tx.set(['view', 'graphs', graphId, 'nodes', nodeId, 'position'], { x: pos.x, y: pos.y })
      } else {
        tx.set(['view', 'graphs', graphId, 'nodes', nodeId], { position: { x: pos.x, y: pos.y } })
      }
    }
    return []
  },
}

// ---------------------------------------------------------------------------
// selection.move {graphId, nodes?, reroutes?, groups?, netViews?}
// ---------------------------------------------------------------------------

const selectionMove: CommandDefinition = {
  id: 'selection.move',
  run(doc, params, tx, context) {
    if (!isObj(params)) return [err('params.invalid', 'selection.move: params must be an object')]
    const def = graphOf(doc, params.graphId)
    if (!def) return [err('graph.missing', `selection.move: unknown graph '${String(params.graphId)}'`)]
    const graphId = params.graphId as string
    const kinds = ['nodes', 'reroutes'] as const
    if (kinds.every((kind) => params[kind] === undefined) && params.boundary === undefined &&
        params.groups === undefined && params.netViews === undefined)
      return [err('params.invalid', 'selection.move: at least one positions map is required')]
    for (const kind of kinds) {
      const positions = params[kind]
      if (positions === undefined) continue
      if (!isObj(positions)) return [err('params.invalid', `selection.move: ${kind} must be a positions map`)]
      for (const [id, pos] of Object.entries(positions)) {
        const exists = kind === 'nodes' ? def.nodes[id] : def.reroutes[id]
        if (!exists) return [err(`${kind.slice(0, -1)}.missing`, `selection.move: unknown ${kind.slice(0, -1)} '${id}'`)]
        if (!isVec2(pos)) return [err('params.invalid', `selection.move: position for '${id}' must be {x,y}`)]
      }
    }
    if (params.boundary !== undefined) {
      if (!isObj(params.boundary)) return [err('params.invalid', 'selection.move: boundary must be a positions map')]
      if (!def.boundary) return [err('boundary.missing', `selection.move: graph '${def.id}' has no boundary`)]
      for (const [side, pos] of Object.entries(params.boundary)) {
        if ((side !== 'inputs' && side !== 'outputs') || !isVec2(pos))
          return [err('params.invalid', `selection.move: boundary position '${side}' is invalid`)]
      }
    }
    if (params.groups !== undefined) {
      if (!isObj(params.groups)) return [err('params.invalid', 'selection.move: groups must be a positions map')]
      for (const [id, pos] of Object.entries(params.groups)) {
        if (!groupOf(doc, graphId, id)) return [err('group.missing', `selection.move: unknown group '${id}'`)]
        if (!isVec2(pos)) return [err('params.invalid', `selection.move: position for group '${id}' must be {x,y}`)]
      }
      const membership = doc.view.graphs[graphId]?.groupMembership
      if (membership !== undefined) {
        const groups = Object.keys(params.groups)
        for (const id of groups) {
          if (groups.some((parent) => parent !== id && belongsToGroup(membership, 'groups', id, parent))) continue
          // Use the same current-membership move as a lone region drag. The
          // explicit positions below still own independently selected items.
          const diagnostics = executeCommand(viewMoveGroup, doc, {
            graphId, groupId: id, bounds: params.groups[id]!, positions: params.nodes ?? {},
            ...(params.reroutes === undefined ? {} : { reroutes: params.reroutes }),
            groups: params.groups,
            ...(params.boundary === undefined ? {} : { boundary: params.boundary }),
          }, tx, context)
          if (diagnostics.some((diagnostic) => diagnostic.severity === 'error')) return diagnostics
        }
      }
    }
    const netViews: NetViewPosition[] = []
    if (params.netViews !== undefined) {
      if (!Array.isArray(params.netViews) || params.netViews.length === 0)
        return [err('params.invalid', 'selection.move: netViews must be a non-empty array')]
      // Tag geometry persists relative to the owning node (its post-move
      // position when this same command moves it), so the tag follows every
      // later node move. A node without a stored view position cannot anchor
      // an offset; the tag keeps absolute geometry until one exists.
      const geometryFor = (ownerId: string, position: { x: number; y: number }): NetViewGeometry => {
        const movedTo = isObj(params.nodes) ? params.nodes[ownerId] : undefined
        const ownerPos = isVec2(movedTo) ? movedTo : tx.current.view.graphs[graphId]?.nodes[ownerId]?.position
        if (ownerPos === undefined) return { kind: 'absolute', x: position.x, y: position.y }
        const snap = (v: number): number => Math.round(v * 100) / 100
        return { kind: 'offset', x: snap(position.x - ownerPos.x), y: snap(position.y - ownerPos.y) }
      }
      for (const view of params.netViews) {
        if (!isObj(view) || typeof view.netId !== 'string' ||
            (view.role !== 'source' && view.role !== 'sink') || !isVec2(view.position))
          return [err('params.invalid', 'selection.move: invalid net view')]
        const net = def.nets[view.netId]
        if (!net) return [err('net.missing', `selection.move: unknown net '${view.netId}'`)]
        if (view.role === 'source') {
          netViews.push({ graphId, netId: view.netId, role: 'source', geometry: geometryFor(net.source.node, view.position) })
          continue
        }
        if (!isPortRef(view.to)) return [err('params.invalid', 'selection.move: sink net view requires a PortRef to')]
        const to = toPortRef(view.to)
        if (!net.sinks.some((sink) => samePortRef(sink, to)))
          return [err('net.sinkMissing', 'selection.move: sink net view must reference a current sink')]
        netViews.push({ graphId, netId: view.netId, role: 'sink', to, geometry: geometryFor(to.node, view.position) })
      }
    }
    if (params.nodes !== undefined) ensureViewGraph(tx, graphId)
    if (params.reroutes !== undefined) ensureViewReroutes(tx, graphId)
    if (params.boundary !== undefined) ensureViewGraph(tx, graphId)
    if (params.groups !== undefined) ensureViewGraph(tx, graphId)
    if (netViews.length > 0) {
      if (tx.current.ext === undefined) tx.set(['ext'], {})
      tx.set(['ext', NET_VIEWS_EXT_KEY], updateNetViewPositions(tx.current, netViews))
    }
    const paths = {
      nodes: 'nodes',
      reroutes: 'reroutes',
    } as const
    for (const kind of kinds) {
      const positions = params[kind] as Record<string, { x: number; y: number }> | undefined
      if (!positions) continue
      for (const [id, pos] of Object.entries(positions)) {
        const path = paths[kind]
        if (kind === 'nodes') keepMovedNeighbour(tx, graphId, id, pos)
        const existing = tx.current.view.graphs[graphId]?.[path]?.[id]
        if (existing) tx.set(['view', 'graphs', graphId, path, id, 'position'], { x: pos.x, y: pos.y })
        else tx.set(['view', 'graphs', graphId, path, id], { position: { x: pos.x, y: pos.y } })
      }
    }
    if (params.boundary !== undefined) {
      const entries = Object.entries(params.boundary as Record<string, { x: number; y: number }>)
      for (const [side, pos] of entries) keepMovedNeighbour(tx, graphId, side, pos, true)
      if (!tx.current.view.graphs[graphId]?.boundary) {
        tx.set(['view', 'graphs', graphId, 'boundary'], Object.fromEntries(
          entries.map(([side, pos]) => [side, { position: { x: pos.x, y: pos.y } }]),
        ))
      } else for (const [side, pos] of entries) {
        const existing = tx.current.view.graphs[graphId]?.boundary?.[side as 'inputs' | 'outputs']
        if (existing) tx.set(['view', 'graphs', graphId, 'boundary', side, 'position'], { x: pos.x, y: pos.y })
        else tx.set(['view', 'graphs', graphId, 'boundary', side], { position: { x: pos.x, y: pos.y } })
      }
    }
    if (params.groups !== undefined) {
      for (const [id, pos] of Object.entries(params.groups as Record<string, { x: number; y: number }>)) {
        const group = tx.current.view.graphs[graphId]?.groups?.[id]
        if (group) tx.set(['view', 'graphs', graphId, 'groups', id, 'bounds'], { ...group.bounds, x: pos.x, y: pos.y })
      }
    }
    return []
  },
}

// ---------------------------------------------------------------------------
// node.setValue {graphId, nodeId, inputId, value}
// ---------------------------------------------------------------------------

const countGroupSchemas = new WeakMap<NodeSchema, boolean>()

/** Immutable schemas need one structural scan, not a walk through widget metadata on every edit. */
const growsByCount = (schema: NodeSchema): boolean => {
  const cached = countGroupSchemas.get(schema)
  if (cached !== undefined) return cached
  const found = allRowsOf(schema.body).some((row) =>
    row.kind === 'group' && typeof row.grows === 'object' && 'count' in row.grows)
  countGroupSchemas.set(schema, found)
  return found
}

/** A wire, named net or subgraph output forward that reads an address of a node. */
export interface WireFromNode {
  readonly kind: 'link' | 'net' | 'forward'
  /** The link, net or boundary output item. */
  readonly id: string
  /** The node's output or field it reads. */
  readonly address: string
}

/** Every wire, named net and subgraph output forward in `def` that reads an address of `nodeId`. */
export function wiresFromNode(def: GraphDef, nodeId: string): readonly WireFromNode[] {
  const wires: WireFromNode[] = []
  for (const link of Object.values(def.links)) {
    if (!('node' in link.from) || link.from.node !== nodeId) continue
    const address = 'tap' in link.from ? link.from.tap : 'port' in link.from ? link.from.port : undefined
    if (address !== undefined) wires.push({ kind: 'link', id: link.id, address })
  }
  for (const net of Object.values(def.nets)) {
    if (net.source.node === nodeId) wires.push({ kind: 'net', id: net.id, address: net.source.port })
  }
  for (const item of boundaryItems(def.boundary, 'outputs')) {
    const binds = item.binds
    if ((binds.kind === 'port' || binds.kind === 'widgetTap') && binds.node === nodeId)
      wires.push({ kind: 'forward', id: item.id, address: binds.kind === 'port' ? binds.port : binds.tap })
  }
  return wires
}

/**
 * Remove wires on members that no longer elaborate. Count-grown members
 * with wired outputs remain as inactive rows and keep their connections.
 */
function removeWiresOfGoneMembers(
  doc: WorkflowDocument,
  graphId: string,
  nodeId: string,
  tx: TransactionBuilder,
  context: CommandExecutionContext,
  resolve: SchemaResolver | undefined,
): void {
  const def = tx.current.graphs[graphId]
  const node = def?.nodes[nodeId]
  if (def === undefined || node === undefined) return
  const wires = wiresFromNode(def, nodeId)
  if (wires.length === 0) return
  const schema = commandSchemaOf(doc, node.type, context, resolve)
  if (schema === undefined || !growsByCount(schema)) return
  const elaborated = elaborateInterface(schema, node, buildGraphConnectivity(def)(asNodeId(nodeId)))
  const gone = wires.filter((wire) => inGoneMember(elaborated, wire.address))
  for (const wire of gone) {
    if (wire.kind === 'link') removeDefinitionLink(graphId, wire.id, tx)
    else if (wire.kind === 'net') removeNet(graphId, wire.id, tx)
  }
  // As removing a forward by hand does: the output item goes.
  const forwards = new Set(gone.flatMap((wire) => wire.kind === 'forward' ? [wire.id] : []))
  if (forwards.size > 0) tx.set(['graphs', graphId, 'boundary'], withBoundaryItems(def.boundary, 'outputs',
    boundaryItems(def.boundary, 'outputs').filter((item) => !forwards.has(item.id))) as unknown as Json)
}

function nodeSetValueOf(resolve?: SchemaResolver): CommandDefinition {
  return {
    id: 'node.setValue',
    run(doc, params, tx, context) {
      if (!isObj(params) || typeof params.nodeId !== 'string' || typeof params.inputId !== 'string')
        return [err('params.invalid', 'node.setValue: params must be {graphId, nodeId, inputId, value}')]
      const def = graphOf(doc, params.graphId)
      if (!def) return [err('graph.missing', `node.setValue: unknown graph '${String(params.graphId)}'`)]
      const node = def.nodes[params.nodeId]
      if (!node) return [err('node.missing', `node.setValue: unknown node '${params.nodeId}'`)]
      if (params.value === undefined)
        return [err('params.invalid', 'node.setValue: value is required')]
      // A shared intention may replay after another viewer stored the same value.
      if (node.values[params.inputId] === undefined || canonicalJson(node.values[params.inputId]!) !== canonicalJson(params.value)) {
        tx.set(
          ['graphs', params.graphId as string, 'nodes', params.nodeId, 'values', params.inputId],
          params.value,
        )
      }
      removeWiresOfGoneMembers(doc, params.graphId as string, params.nodeId, tx, context, resolve)
      return []
    },
  }
}

// ---------------------------------------------------------------------------
// occurrence.setListCount {graphId, nodeId, instancePath, inputId, value?}
// ---------------------------------------------------------------------------

function occurrenceSetListCountOf(resolve?: SchemaResolver): CommandDefinition {
  return {
    id: 'occurrence.setListCount',
    prepareForSharedReplay(doc, params, context) {
      if (!isObj(params) || typeof params.graphId !== 'string' || typeof params.nodeId !== 'string') return undefined
      const resolver = schemaResolverForCommand(doc, context, resolve)
      if (resolver === undefined) return undefined
      const schemas: Record<string, NodeSchema> = {}
      for (const graph of Object.values(doc.graphs)) for (const node of Object.values(graph.nodes)) {
        const schema = resolver(node.type)
        if (schema !== undefined) schemas[node.type] = schema
      }
      return { ok: true, params: { ...params, schemaSnapshot: schemas as unknown as Json } }
    },
    run(doc, params, tx, context) {
      if (!isObj(params) || typeof params.graphId !== 'string' || typeof params.nodeId !== 'string' ||
          typeof params.inputId !== 'string' || !Array.isArray(params.instancePath) || params.instancePath.length === 0 ||
          !params.instancePath.every((hop) => typeof hop === 'string')) {
        return [err('params.invalid', 'occurrence.setListCount: params must include graphId, nodeId, inputId and a nonempty instancePath')]
      }
      const instancePath = (params.instancePath as string[]).map(asNodeId)
      const graph = graphAtInstancePath(doc, instancePath)
      const node = graph?.nodes[params.nodeId]
      if (graph?.id !== params.graphId || node === undefined) return [err('occurrence.missing', 'occurrence.setListCount: node occurrence is gone')]
      const snapshot = params.schemaSnapshot
      const resolver: SchemaResolver | undefined = context.kind === 'shared-replay'
        ? isObj(snapshot) ? (type) => snapshot[type] as unknown as NodeSchema | undefined : undefined
        : schemaResolverForCommand(doc, context, resolve)
      const schema = resolver?.(node.type)
      const input = schema && inputsOf(schema).find((input) => input.id === params.inputId && input.listCountOf !== undefined)
      if (input === undefined) return [err('input.notListCount', 'occurrence.setListCount: field is not a declared list count')]
      let value = params.value
      const min = input.widget?.options['min']
      const max = input.widget?.options['max']
      if (value !== undefined && (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0 ||
          typeof min === 'number' && value < min || typeof max === 'number' && value > max)) {
        return [err('value.invalid', 'occurrence.setListCount: count is outside the declared limits')]
      }
      let missingSchema = false
      const countResolver: SchemaResolver = (type) => {
        const schema = resolver!(type)
        if (schema === undefined && subgraphDefIdOf(type) === undefined) missingSchema = true
        return schema
      }
      const known = solveOccurrenceTypes(doc, countResolver, graph.id, instancePath)?.listCountOf(node.id, 'input', input.listCountOf!)
      if (context.kind === 'shared-replay' && missingSchema) return [err('schema.missing', 'occurrence.setListCount: incoming count needs a declaration unavailable to this edit')]
      if (known !== undefined) {
        if (typeof min === 'number' && known < min || typeof max === 'number' && known > max) return []
        value = known
      }
      const owner = { instancePath, node: node.id }
      const key = occurrenceKey(owner)
      const state = tx.current.occurrenceListCounts?.[key]
      if (state?.counts[params.inputId] === value) return []
      if (value === undefined) {
        tx.remove(['occurrenceListCounts', key, 'counts', params.inputId])
        if (Object.keys(tx.current.occurrenceListCounts![key]!.counts).length === 0) tx.remove(['occurrenceListCounts', key])
      } else {
        if (tx.current.occurrenceListCounts === undefined) tx.set(['occurrenceListCounts'], {})
        tx.set(['occurrenceListCounts', key], { owner, graphId: graph.id, counts: { ...state?.counts, [params.inputId]: value } } as unknown as Json)
      }
      return []
    },
  }
}

// ---------------------------------------------------------------------------
// image.applyAsset {graphId, nodeId, inputId, expectedSourceDigest, asset}
// ---------------------------------------------------------------------------

function imageApplyAssetOf(resolve?: (type: string) => NodeSchema | undefined): CommandDefinition {
  return {
    id: 'image.applyAsset',
    run(doc, params, tx, context) {
      if (
        !isObj(params) ||
        Object.keys(params).length !== 5 ||
        typeof params.graphId !== 'string' ||
        typeof params.nodeId !== 'string' ||
        typeof params.inputId !== 'string' ||
        typeof params.expectedSourceDigest !== 'string' ||
        !/^blake3:[0-9a-f]{64}$/.test(params.expectedSourceDigest) ||
        !isCompleteAssetRef(params.asset)
      ) {
        return [err(
          'params.invalid',
          'image.applyAsset: params must be {graphId, nodeId, inputId, expectedSourceDigest, asset: AssetRef}',
        )]
      }
      const def = graphOf(doc, params.graphId)
      if (!def) return [err('graph.missing', `image.applyAsset: unknown graph '${params.graphId}'`)]
      const node = def.nodes[params.nodeId]
      if (!node) return [err('node.missing', `image.applyAsset: unknown node '${params.nodeId}'`)]
      const schema = commandSchemaOf(doc, node.type, context, resolve)
      if (!schema) return [err('schema.missing', `image.applyAsset: no schema for '${node.type}'`)]
      const input = inputsOf(schema).find((item) => item.id === params.inputId)
      if (input === undefined || !isImageAssetInput(input)) {
        return [err(
          'image.inputInvalid',
          `image.applyAsset: '${params.inputId}' is not a writable image asset input`,
        )]
      }
      const driven = Object.values(def.links).some((link) =>
        'node' in link.to && 'port' in link.to && link.to.node === params.nodeId && link.to.port === params.inputId) ||
        Object.values(def.nets).some((net) => net.sinks.some((sink) =>
          sink.node === params.nodeId && sink.port === params.inputId))
      if (driven) return [err('image.inputDriven', `image.applyAsset: '${params.inputId}' is driven`)]
      const source = node.values[params.inputId]
      if (!isCompleteAssetRef(source) || !source.mediaType.startsWith('image/')) {
        return [err('image.sourceInvalid', `image.applyAsset: '${params.inputId}' has no complete image AssetRef`)]
      }
      if (source.digest !== params.expectedSourceDigest) {
        return [err('image.sourceChanged', `image.applyAsset: source '${params.inputId}' changed during editing`)]
      }
      if (!params.asset.mediaType.startsWith('image/')) {
        return [err('image.assetInvalid', 'image.applyAsset: replacement AssetRef must have an image media type')]
      }
      tx.set(
        ['graphs', params.graphId, 'nodes', params.nodeId, 'values', params.inputId],
        params.asset,
      )
      return []
    },
  }
}

// ---------------------------------------------------------------------------
// text.splice {graphId, nodeId, inputId, offset, deleteCount, insert}
// ---------------------------------------------------------------------------

const textSplice: CommandDefinition = {
  id: 'text.splice',
  transformForRebase(params, oldDoc, newDoc) {
    if (!isObj(params)) return undefined
    const { graphId, nodeId, inputId, offset, deleteCount, insert } = params
    if (
      typeof graphId !== 'string' ||
      typeof nodeId !== 'string' ||
      typeof inputId !== 'string' ||
      typeof offset !== 'number' ||
      typeof deleteCount !== 'number' ||
      typeof insert !== 'string'
    ) return undefined
    const oldValue = oldDoc.graphs[graphId]?.nodes[nodeId]?.values[inputId]
    const newValue = newDoc.graphs[graphId]?.nodes[nodeId]?.values[inputId]
    if (typeof oldValue !== 'string' || typeof newValue !== 'string' || oldValue === newValue) return undefined
    const foreign = spliceDiff(oldValue, newValue)
    if (!foreign) return undefined
    const transformed = transformSplice({ offset, deleteCount, insert }, foreign)
    const clampedOffset = Math.min(Math.max(0, transformed.offset), newValue.length)
    const clampedDeleteCount = Math.min(
      Math.max(0, transformed.deleteCount),
      newValue.length - clampedOffset,
    )
    return { ...params, offset: clampedOffset, deleteCount: clampedDeleteCount }
  },
  run(doc, params, tx) {
    if (
      !isObj(params) ||
      typeof params.graphId !== 'string' ||
      typeof params.nodeId !== 'string' ||
      typeof params.inputId !== 'string' ||
      !Number.isSafeInteger(params.offset) ||
      (params.offset as number) < 0 ||
      !Number.isSafeInteger(params.deleteCount) ||
      (params.deleteCount as number) < 0 ||
      typeof params.insert !== 'string'
    ) {
      return [err('params.invalid', 'text.splice: params must be {graphId, nodeId, inputId, offset, deleteCount, insert}')]
    }
    const def = graphOf(doc, params.graphId)
    if (!def) return [err('graph.missing', `text.splice: unknown graph '${params.graphId}'`)]
    const node = def.nodes[params.nodeId]
    if (!node) return [err('node.missing', `text.splice: unknown node '${params.nodeId}'`)]
    const value = node.values[params.inputId]
    if (typeof value !== 'string') {
      return [err('text.notString', `text.splice: value '${params.inputId}' must exist and be a string`)]
    }
    const offset = params.offset as number
    const deleteCount = params.deleteCount as number
    if (offset > value.length || offset + deleteCount > value.length) {
      return [err('params.invalid', 'text.splice: range must be within the stored string')]
    }
    tx.set(
      ['graphs', params.graphId, 'nodes', params.nodeId, 'values', params.inputId],
      value.slice(0, offset) + params.insert + value.slice(offset + deleteCount),
    )
    return []
  },
}

const CONTROLLER_MODES = new Set<ControllerMode>(['fixed', 'increment', 'decrement', 'randomize'])

/** Chain state affects subsequent edits, not execution or the stored input values. */
const nodeSetNumberChain: CommandDefinition = {
  id: 'node.setNumberChain',
  run(doc, params, tx) {
    if (!isObj(params) || typeof params.nodeId !== 'string' ||
      typeof params.inputId !== 'string' || params.inputId.length === 0 ||
      (params.state !== null && !isObj(params.state))) {
      return [err('params.invalid', 'node.setNumberChain: expected {graphId, nodeId, inputId, state: object|null}')]
    }
    const graph = graphOf(doc, params.graphId)
    if (!graph) return [err('graph.missing', 'node.setNumberChain: unknown graph')]
    const node = graph.nodes[params.nodeId]
    if (!node) return [err('node.missing', 'node.setNumberChain: unknown node')]
    const ratio = params.state?.ratio
    if (ratio !== undefined && (!Array.isArray(ratio) || ratio.length !== 2 ||
      !ratio.every(value => typeof value === 'number' && Number.isFinite(value) && value > 0))) {
      return [err('params.invalid', 'node.setNumberChain: ratio requires two finite positive numbers')]
    }
    const path = ['graphs', graph.id, 'nodes', params.nodeId, 'numberChains']
    if (params.state === null) {
      if (node.numberChains?.[params.inputId] === undefined) return []
      if (Object.keys(node.numberChains).length === 1) tx.remove(path)
      else tx.remove([...path, params.inputId])
    } else {
      if (node.numberChains === undefined) tx.set(path, {})
      tx.set([...path, params.inputId], ratio === undefined ? {} : { ratio })
    }
    return []
  },
}

/** Schema-aware node controller command over the active elaborated interface. */
function nodeSetControllerOf(resolve?: (type: string) => NodeSchema | undefined): CommandDefinition {
  return {
    id: 'node.setController',
    run(doc, params, tx, context) {
      if (!isObj(params) || typeof params.nodeId !== 'string' || typeof params.inputId !== 'string' || params.mode === undefined)
        return [err('params.invalid', 'node.setController: params must be {graphId, nodeId, inputId, mode|null}')]
      const def = graphOf(doc, params.graphId)
      if (!def) return [err('graph.missing', `node.setController: unknown graph '${String(params.graphId)}'`)]
      const node = def.nodes[params.nodeId]
      if (!node) return [err('node.missing', `node.setController: unknown node '${params.nodeId}'`)]
      const schema = commandSchemaOf(doc, node.type, context, resolve)
      if (schema) {
        const input = elabInputsOf(elaborateInterface(
          schema,
          node,
          buildGraphConnectivity(def)(node.id),
          { promoteGhosts: false, nodeId: node.id },
        )).find((candidate) => valueKeyOf(candidate) === params.inputId)
        if (input?.spec.widget?.controller === undefined)
          return [err('params.invalid', `node.setController: '${params.inputId}' is not a controller-enabled widget input`)]
      }
      if (params.mode !== null && (typeof params.mode !== 'string' || !CONTROLLER_MODES.has(params.mode as ControllerMode)))
        return [err('params.invalid', `node.setController: mode must be one of ${[...CONTROLLER_MODES].join('|')} or null`)]
      const path = ['graphs', params.graphId as string, 'nodes', params.nodeId, 'controllers', params.inputId]
      if (params.mode === null) tx.remove(path)
      else {
        if (!node.controllers) tx.set(['graphs', params.graphId as string, 'nodes', params.nodeId, 'controllers'], {})
        tx.set(path, params.mode)
      }
      return []
    },
  }
}

// ---------------------------------------------------------------------------
// node.setValues {graphId, nodeId, values: Record<string, Json>, unset?: string[]}
// ---------------------------------------------------------------------------

/**
 * Atomic multi-value write: one dispatch = one undo step. The schema-aware
 * caller computes WHAT to write. Entries whose stored value already equals
 * the new value (canonical JSON) are skipped, so a fully-matching dispatch is
 * a no-op success with no undo entry. `unset` empties fields: an automatic
 * field returning to automatic, or a primitive's limits when it goes back to
 * the fields it feeds. A key with nothing stored is skipped the same way.
 */
function nodeSetValuesOf(resolve?: SchemaResolver): CommandDefinition {
  return {
    id: 'node.setValues',
    run(doc, params, tx, context) {
      if (!isObj(params) || typeof params.nodeId !== 'string' || !isObj(params.values))
        return [err('params.invalid', 'node.setValues: params must be {graphId, nodeId, values}')]
      const def = graphOf(doc, params.graphId)
      if (!def) return [err('graph.missing', `node.setValues: unknown graph '${String(params.graphId)}'`)]
      const node = def.nodes[params.nodeId]
      if (!node) return [err('node.missing', `node.setValues: unknown node '${params.nodeId}'`)]
      const entries = Object.entries(params.values)
      for (const [key, value] of entries) {
        if (value === undefined)
          return [err('params.invalid', `node.setValues: value for '${key}' is required`)]
      }
      const unset = params.unset ?? []
      if (!Array.isArray(unset) || !unset.every((key) => typeof key === 'string' && !Object.hasOwn(params.values as JsonObject, key)))
        return [err('params.invalid', 'node.setValues: unset must list keys that values does not set')]
      if (params.preset === true && node.modelProfile) {
        const eligible = node.modelProfile.eligible.filter(key => !Object.hasOwn(params.values as JsonObject, key))
        if (eligible.length !== node.modelProfile.eligible.length)
          tx.set(['graphs', params.graphId as string, 'nodes', params.nodeId, 'modelProfile', 'eligible'], eligible)
      }
      for (const [key, value] of entries) {
        const current = node.values[key]
        if (current !== undefined && canonicalJson(current) === canonicalJson(value)) continue
        tx.set(['graphs', params.graphId as string, 'nodes', params.nodeId, 'values', key], value)
      }
      for (const key of unset as string[]) {
        if (Object.hasOwn(node.values, key)) tx.remove(['graphs', params.graphId as string, 'nodes', params.nodeId, 'values', key])
      }
      removeWiresOfGoneMembers(doc, params.graphId as string, params.nodeId, tx, context, resolve)
      return []
    },
  }
}

// ---------------------------------------------------------------------------
// node.setMode {graphId, nodeIds, mode: 'active'|'muted'|'bypassed'}
// ---------------------------------------------------------------------------

const NODE_MODES: readonly NodeMode[] = ['active', 'muted', 'bypassed']

const nodeSetMode: CommandDefinition = {
  id: 'node.setMode',
  run(doc, params, tx) {
    if (!isObj(params) || !Array.isArray(params.nodeIds))
      return [err('params.invalid', 'node.setMode: params must be {graphId, nodeIds[], mode}')]
    if (!NODE_MODES.includes(params.mode as NodeMode))
      return [err('params.invalid', `node.setMode: mode must be one of ${NODE_MODES.join('/')}`)]
    const def = graphOf(doc, params.graphId)
    if (!def) return [err('graph.missing', `node.setMode: unknown graph '${String(params.graphId)}'`)]
    const graphId = params.graphId as string
    const mode = params.mode as NodeMode
    for (const nodeId of params.nodeIds) {
      if (typeof nodeId !== 'string' || !def.nodes[nodeId])
        return [err('node.missing', `node.setMode: unknown node '${String(nodeId)}'`)]
      if (mode === 'bypassed' && def.nodes[nodeId]!.region !== undefined)
        return [err('compile.region.bypassUnsupported', 'A repeating frame cannot be bypassed. Mute it instead.')]
      tx.set(['graphs', graphId, 'nodes', nodeId, 'mode'], mode)
    }
    return []
  },
}

// ---------------------------------------------------------------------------
// node.setTitle {graphId, nodeId, title: string | null}
// ---------------------------------------------------------------------------

const nodeSetTitle: CommandDefinition = {
  id: 'node.setTitle',
  run(doc, params, tx) {
    if (!isObj(params) || typeof params.nodeId !== 'string' || (typeof params.title !== 'string' && params.title !== null))
      return [err('params.invalid', 'node.setTitle: params must be {graphId, nodeId, title: string|null}')]
    const def = graphOf(doc, params.graphId)
    if (!def) return [err('graph.missing', `node.setTitle: unknown graph '${String(params.graphId)}'`)]
    const node = def.nodes[params.nodeId]
    if (!node)
      return [err('node.missing', `node.setTitle: unknown node '${params.nodeId}'`)]
    const subgraphId = subgraphDefIdOf(node.type)
    if (subgraphId !== undefined) {
      const subgraph = doc.graphs[subgraphId]
      if (!subgraph) return [err('graph.missing', `node.setTitle: unknown subgraph '${subgraphId}'`)]
      if (params.title !== null) tx.set(['graphs', subgraphId, 'name'], params.title)
      for (const graph of Object.values(doc.graphs)) {
        for (const use of Object.values(graph.nodes)) {
          if (use.type === node.type && use.title !== undefined)
            tx.remove(['graphs', graph.id, 'nodes', use.id, 'title'])
        }
      }
      return []
    }
    const path = ['graphs', params.graphId as string, 'nodes', params.nodeId, 'title']
    if (params.title === null) {
      if (node.title !== undefined) tx.remove(path)
    }
    else tx.set(path, params.title)
    return []
  },
}

// ---------------------------------------------------------------------------
// node.setPreviews {graphId, nodeIds, previews: PreviewMode | null}
// ---------------------------------------------------------------------------

const nodeSetPreviews: CommandDefinition = {
  id: 'node.setPreviews',
  run(doc, params, tx) {
    if (!isObj(params) || !Array.isArray(params.nodeIds))
      return [err('params.invalid', 'node.setPreviews: params must be {graphId, nodeIds[], previews: mode|null}')]
    if (params.previews !== null && !PREVIEW_MODES.includes(params.previews as PreviewMode))
      return [err('params.invalid', `node.setPreviews: previews must be null or one of ${PREVIEW_MODES.join('/')}`)]
    const previews = params.previews as PreviewMode | null
    const def = graphOf(doc, params.graphId)
    if (!def) return [err('graph.missing', `node.setPreviews: unknown graph '${String(params.graphId)}'`)]
    const graphId = params.graphId as string
    const nodeIds = new Set<string>()
    for (const nodeId of params.nodeIds) {
      if (typeof nodeId !== 'string' || !def.nodes[nodeId])
        return [err('node.missing', `node.setPreviews: unknown node '${String(nodeId)}'`)]
      nodeIds.add(nodeId)
    }
    for (const nodeId of nodeIds) {
      const path = ['graphs', graphId, 'nodes', nodeId, 'previews']
      if (previews === null) {
        if (def.nodes[nodeId]!.previews !== undefined) tx.remove(path)
      }
      else tx.set(path, previews)
    }
    return []
  },
}

const nodeSetGeneratePolicy: CommandDefinition = {
  id: 'node.setGeneratePolicy',
  run(doc, params, tx) {
    if (!isObj(params) || typeof params.graphId !== 'string' || typeof params.nodeId !== 'string' ||
        (params.policy !== null && params.policy !== 'everyRun')) return [err('params.invalid', 'Invalid generation policy')]
    const node = doc.graphs[params.graphId]?.nodes[params.nodeId]
    if (!node || !partnerGenerationTypes.has(node.type)) return [err('params.invalid', 'Node does not support generation policy')]
    const path = ['graphs', params.graphId, 'nodes', params.nodeId, 'generatePolicy']
    if (params.policy !== null) tx.set(path, params.policy)
    else if (node.generatePolicy !== undefined) tx.remove(path)
    return []
  },
}

// ---------------------------------------------------------------------------
// workflow.setPreviews {previews: PreviewMode | null}
// ---------------------------------------------------------------------------

const workflowSetPreviews: CommandDefinition = {
  id: 'workflow.setPreviews',
  run(doc, params, tx) {
    if (!isObj(params))
      return [err('params.invalid', 'workflow.setPreviews: params must be {previews: mode|null}')]
    if (params.previews !== null && !PREVIEW_MODES.includes(params.previews as PreviewMode))
      return [err('params.invalid', `workflow.setPreviews: previews must be null or one of ${PREVIEW_MODES.join('/')}`)]
    const previews = params.previews as PreviewMode | null
    if (previews === null) {
      if (doc.previews !== undefined) tx.remove(['previews'])
    }
    else tx.set(['previews'], previews)
    return []
  },
}

const workflowSetImageStorageFloat16: CommandDefinition = {
  id: 'workflow.setImageStorageFloat16',
  run(doc, params, tx) {
    if (!isObj(params) || typeof params.enabled !== 'boolean')
      return [err('params.invalid', 'workflow.setImageStorageFloat16: enabled must be a boolean')]
    if (params.enabled) tx.set(['imageStorageFloat16'], true)
    else if (doc.imageStorageFloat16 !== undefined) tx.remove(['imageStorageFloat16'])
    return []
  },
}

// ---------------------------------------------------------------------------
// link.connect {graphId, from: Endpoint, to: Endpoint}
// ---------------------------------------------------------------------------

/** Shared definition edits never displace a driver owned by one occurrence. */
function occurrenceDriverConflict(doc: WorkflowDocument, graphId: string, to: LinkEndpoint): boolean {
  return Object.values(doc.occurrenceTopologies ?? {}).some((topology) =>
    Object.values(topology.links).some((link) =>
      link.to.kind === 'body'
        ? topology.bodyGraph === graphId && sameEndpoint(link.to.endpoint, to)
        : isPortEndpoint(to) && occurrenceBoundaryTargets(doc, link.to, graphId, to),
    ),
  )
}

/**
 * Shared structural validation for connecting `from` -> `to`. Returns an
 * error diagnostic or undefined. Type compatibility stays advisory; a
 * pinless field cannot receive a runtime wire that changes its structure.
 */
function connectError(doc: WorkflowDocument, def: GraphDef, graphId: string, from: LinkEndpoint, to: LinkEndpoint, what: string, context: CommandExecutionContext): Diagnostic | undefined {
  const refs = [...endpointRefs(graphId, from, 'output'), ...endpointRefs(graphId, to, 'input')]
  if (isWidgetTapRef(to))
    return err('link.tapTarget', `${what}: widget taps produce, never consume (cannot be a link target)`, refs)
  if (isPortEndpoint(from) && isPortEndpoint(to) && from.node === to.node)
    return err('link.selfLoop', `${what}: cannot connect a node to itself`, refs)
  if (isWidgetTapRef(from) && isPortEndpoint(to) && from.node === to.node && from.tap === to.port)
    return err('link.selfLoop', `${what}: cannot connect a widget tap to its own input`, refs)
  if (isWidgetTapRef(from) && wouldCreateTapCycle(def, from, to))
    return err('link.tapCycle', `${what}: connection would create a widget tap cycle`, refs)
  if (isRerouteRef(to)) {
    if (isRerouteRef(from) && from.reroute === to.reroute)
      return err('link.selfLoop', `${what}: cannot connect a reroute to itself`, refs)
    if (wouldCreateRerouteCycle(def, from, to.reroute))
      return err('reroute.cycle', `${what}: connection would create a reroute cycle`, refs)
  }
  if (isPortEndpoint(to)) {
    const node = def.nodes[to.node]
    const schema = node && commandSchemaOf(doc, node.type, context)
    const input = schema && elabInputsOf(elaborateInterface(schema, node!)).find((input) => input.address.port === to.port)
    if (input?.spec.socketless === true)
      return err('link.socketless', `${what}: '${to.port}' has no input pin`, refs)
  }
  return undefined
}

const linkConnect: CommandDefinition = {
  id: 'link.connect',
  run(doc, params, tx, context) {
    if (!isObj(params) || !isEndpoint(params.from) || !isEndpoint(params.to))
      return [err('params.invalid', 'link.connect: params must be {graphId, from: Endpoint, to: Endpoint}')]
    const def = graphOf(doc, params.graphId)
    if (!def) return [err('graph.missing', `link.connect: unknown graph '${String(params.graphId)}'`)]
    const graphId = params.graphId as string
    const fromErr = endpointError(def, graphId, params.from, 'output', 'link.connect')
    if (fromErr) return [fromErr]
    const toErr = endpointError(def, graphId, params.to, 'input', 'link.connect')
    if (toErr) return [toErr]
    const from = toEndpoint(params.from)
    const to = toEndpoint(params.to)
    const connErr = connectError(doc, def, graphId, from, to, 'link.connect', context)
    if (connErr) return [connErr]
    if (occurrenceDriverConflict(doc, graphId, to))
      return [err('occurrence.topology.definitionReferenced', 'link.connect: an occurrence-local link already drives this input')]

    removeDriver(def, graphId, to, tx)
    const id = allocateOne(tx, graphId, def, 'l')
    const link: LinkData = { id: id as LinkData['id'], from, to }
    tx.set(['graphs', graphId, 'links', id], link as unknown as Json)
    const resolve = schemaResolverForCommand(tx.current, context)
    const correction = isObj(params.correct) ? params.correct
      : params.correct === null || resolve === undefined ? undefined : primitiveCorrectionOf(tx.current, graphId, from, resolve)
    if (correction !== undefined && typeof correction.node === 'string' && typeof correction.valueKey === 'string' &&
      typeof correction.value === 'number' && def.nodes[correction.node] !== undefined) {
      tx.set(['graphs', graphId, 'nodes', correction.node, 'values', correction.valueKey], correction.value)
    }
    return []
  },
  prepareForSharedReplay(doc, params, context) {
    if (!isObj(params) || params.correct !== undefined || !isEndpoint(params.from) || !isEndpoint(params.to)) return undefined
    const graphId = params.graphId as string
    const def = graphOf(doc, graphId)
    const resolve = schemaResolverForCommand(doc, context)
    if (!def || resolve === undefined) return undefined
    const from = toEndpoint(params.from)
    const to = toEndpoint(params.to)
    const links = Object.fromEntries(Object.entries(def.links).filter(([, link]) => !sameEndpoint(link.to, to)))
    const prospective = { ...doc, graphs: { ...doc.graphs, [graphId]: { ...def, links: { ...links, prospective: { id: 'prospective', from, to } } } } } as WorkflowDocument
    const correct = primitiveCorrectionOf(prospective, graphId, from, resolve)
    // No correction is also a captured decision; replay must not solve it again.
    return { ok: true, params: { ...params, correct: correct ?? null } }
  },
}

/**
 * Plugging a primitive into a field whose range does not hold its value
 * moves the value to the nearest end of the range, in the same undo step as
 * the wire. Nothing else ever corrects a primitive's value.
 */
function primitiveCorrectionOf(doc: WorkflowDocument, graphId: string, from: LinkEndpoint, resolve: SchemaResolver): JsonObject | undefined {
  if (!isPortEndpoint(from)) return undefined
  const node = doc.graphs[graphId]?.nodes[from.node]
  const schema = node && resolve(node.type)
  const shape = schema && primitiveOf(schema)
  if (!node || !shape || shape.output.id !== from.port) return undefined
  const value = node.values[shape.value.id]
  const options = documentPrimitiveResolver(doc, resolve)(graphId, node)?.spec?.options
  if (typeof value !== 'number' || options === undefined) return undefined
  const min = typeof options['min'] === 'number' ? options['min'] : -Infinity
  const max = typeof options['max'] === 'number' ? options['max'] : Infinity
  if (min > max || (value >= min && value <= max)) return undefined
  return { node: node.id, valueKey: shape.value.id, value: value < min ? min : max }
}

// ---------------------------------------------------------------------------
// link.rewire {graphId, linkId, to: PortRef}
//
// Move an existing link's target end in ONE transaction (one undo step): the
// UI gesture "grab a connected input pin, drop it on another input". The
// displaced driver at the new target (if any) is removed atomically.
// ---------------------------------------------------------------------------

const linkRewire: CommandDefinition = {
  id: 'link.rewire',
  run(doc, params, tx, context) {
    if (!isObj(params) || typeof params.linkId !== 'string' || !isEndpoint(params.to))
      return [err('params.invalid', 'link.rewire: params must be {graphId, linkId, to: Endpoint}')]
    const def = graphOf(doc, params.graphId)
    if (!def) return [err('graph.missing', `link.rewire: unknown graph '${String(params.graphId)}'`)]
    const graphId = params.graphId as string
    const link = def.links[params.linkId]
    if (!link) return [err('link.missing', `link.rewire: unknown link '${params.linkId}'`)]
    const toErr = endpointError(def, graphId, params.to, 'input', 'link.rewire')
    if (toErr) return [toErr]
    const to = toEndpoint(params.to)
    if (sameEndpoint(link.to, to)) return [] // no-op
    const connErr = connectError(doc, def, graphId, link.from, to, 'link.rewire', context)
    if (connErr) return [connErr]
    if (occurrenceDriverConflict(doc, graphId, to))
      return [err('occurrence.topology.definitionReferenced', 'link.rewire: an occurrence-local link already drives this input')]

    removeDriver(def, graphId, to, tx)
    tx.set(['graphs', graphId, 'links', params.linkId, 'to'], to as unknown as Json)
    return []
  },
}

// ---------------------------------------------------------------------------
// link.rewireSource {graphId, linkIds, from: Endpoint}
//
// Move the SOURCE end of one or more links in ONE transaction (one undo
// step): the UI gesture "Shift-grab a connected output pin, drop the whole
// fan-out on another output". Link identities survive, so selection/undo
// stay stable. All-or-nothing: any invalid pairing rejects the whole move.
// ---------------------------------------------------------------------------

const linkRewireSource: CommandDefinition = {
  id: 'link.rewireSource',
  run(doc, params, tx, context) {
    if (
      !isObj(params) ||
      !Array.isArray(params.linkIds) ||
      params.linkIds.length === 0 ||
      !params.linkIds.every((l) => typeof l === 'string') ||
      !isEndpoint(params.from)
    )
      return [err('params.invalid', 'link.rewireSource: params must be {graphId, linkIds: [string, ...], from: Endpoint}')]
    const def = graphOf(doc, params.graphId)
    if (!def) return [err('graph.missing', `link.rewireSource: unknown graph '${String(params.graphId)}'`)]
    const graphId = params.graphId as string
    const fromErr = endpointError(def, graphId, params.from, 'output', 'link.rewireSource')
    if (fromErr) return [fromErr]
    const from = toEndpoint(params.from)
    const linkIds = params.linkIds as readonly string[]
    for (const linkId of linkIds) {
      const link = def.links[linkId]
      if (!link) return [err('link.missing', `link.rewireSource: unknown link '${linkId}'`)]
      if (sameEndpoint(link.from, from)) continue // no-op member
      const connErr = connectError(doc, def, graphId, from, link.to, 'link.rewireSource', context)
      if (connErr) return [connErr]
    }
    for (const linkId of linkIds) {
      const link = def.links[linkId]!
      if (sameEndpoint(link.from, from)) continue
      tx.set(['graphs', graphId, 'links', linkId, 'from'], from as unknown as Json)
    }
    return []
  },
}

// ---------------------------------------------------------------------------
// link.disconnect {graphId, linkId}
// ---------------------------------------------------------------------------

const linkDisconnect: CommandDefinition = {
  id: 'link.disconnect',
  run(doc, params, tx) {
    if (!isObj(params) || typeof params.linkId !== 'string')
      return [err('params.invalid', 'link.disconnect: params must be {graphId, linkId}')]
    const def = graphOf(doc, params.graphId)
    if (!def) return [err('graph.missing', `link.disconnect: unknown graph '${String(params.graphId)}'`)]
    if (!def.links[params.linkId])
      return [err('link.missing', `link.disconnect: unknown link '${params.linkId}'`)]
    removeDefinitionLink(params.graphId as string, params.linkId, tx)
    return []
  },
}

// ---------------------------------------------------------------------------
// net.disconnectInput {graphId, to: PortRef}  (detach one sink from its net)
// ---------------------------------------------------------------------------

const netDisconnectInput: CommandDefinition = {
  id: 'net.disconnectInput',
  run(doc, params, tx) {
    if (!isObj(params) || !isPortRef(params.to))
      return [err('params.invalid', 'net.disconnectInput: params must be {graphId, to: PortRef}')]
    const def = graphOf(doc, params.graphId)
    if (!def) return [err('graph.missing', `net.disconnectInput: unknown graph '${String(params.graphId)}'`)]
    const target = toPortRef(params.to)
    const graphId = params.graphId as string
    let touched = false
    for (const [netId, net] of Object.entries(def.nets)) {
      if (params.netId !== undefined && params.netId !== netId) continue
      const kept = net.sinks.filter((s) => !samePortRef(s, target))
      if (kept.length !== net.sinks.length) {
        removeNetDeliverySuppressions(graphId, netId, [target], tx)
        tx.set(['graphs', graphId, 'nets', netId, 'sinks'], kept as unknown as Json)
        removeAuthoredNetViews(tx, (position) =>
          position.graphId === graphId && position.netId === netId &&
          position.role === 'sink' && samePortRef(position.to, target),
        )
        touched = true
      }
    }
    if (!touched)
      return [err('net.sinkMissing', 'net.disconnectInput: no net sink feeds that input')]
    return []
  },
}

// ---------------------------------------------------------------------------
// net.create {graphId, name, source: PortRef}
//
// Promote an output port to a named net (the 'Set' half of get/set, without
// fake nodes: nets are first-class hyperedges). Sinks attach separately via
// net.connectInput. Scoped to ONE graph definition by construction.
// ---------------------------------------------------------------------------

/** Non-empty, unique within the graph def (name IS the user-facing address). */
function netNameError(def: GraphDef, name: unknown, exceptNetId?: string): string | undefined {
  if (typeof name !== 'string' || name.trim().length === 0) return 'name must be a non-empty string'
  const taken = Object.values(def.nets).some((n) => n.name === name && n.id !== exceptNetId)
  return taken ? `a net named '${name}' already exists in this graph` : undefined
}

const netCreate: CommandDefinition = {
  id: 'net.create',
  run(doc, params, tx) {
    if (!isObj(params) || !isPortRef(params.source))
      return [err('params.invalid', 'net.create: params must be {graphId, name, source: PortRef}')]
    const def = graphOf(doc, params.graphId)
    if (!def) return [err('graph.missing', `net.create: unknown graph '${String(params.graphId)}'`)]
    const nameErr = netNameError(def, params.name)
    if (nameErr) return [err('net.name', `net.create: ${nameErr}`)]
    if (!def.nodes[params.source.node])
      return [err('node.missing', `net.create: unknown source node '${params.source.node}'`)]

    const graphId = params.graphId as string
    const id = allocateOne(tx, graphId, def, 'net')
    tx.set(['graphs', graphId, 'nets', id], {
      id,
      name: (params.name as string).trim(),
      source: toPortRef(params.source),
      sinks: [],
    } as unknown as Json)
    return []
  },
}

// ---------------------------------------------------------------------------
// net.connectInput {graphId, netId, to: PortRef}
//
// Attach an input as a sink (the 'Get' half). Replaces whatever currently
// drives the input (I5: one driver), like link.connect.
// ---------------------------------------------------------------------------

const netConnectInput: CommandDefinition = {
  id: 'net.connectInput',
  run(doc, params, tx, context) {
    if (!isObj(params) || typeof params.netId !== 'string' || !isPortRef(params.to))
      return [err('params.invalid', 'net.connectInput: params must be {graphId, netId, to: PortRef}')]
    const def = graphOf(doc, params.graphId)
    if (!def) return [err('graph.missing', `net.connectInput: unknown graph '${String(params.graphId)}'`)]
    const net = def.nets[params.netId]
    if (!net) return [err('net.missing', `net.connectInput: unknown net '${params.netId}'`)]
    if (!def.nodes[params.to.node])
      return [err('node.missing', `net.connectInput: unknown target node '${params.to.node}'`)]
    if (net.source.node === params.to.node)
      return [err('link.selfLoop', 'net.connectInput: cannot feed a node from its own net')]
    const target = toPortRef(params.to)
    if (net.sinks.some((s) => samePortRef(s, target))) return [] // already a sink: no-op

    const graphId = params.graphId as string
    const connErr = connectError(doc, def, graphId, net.source, target, 'net.connectInput', context)
    if (connErr) return [connErr]
    if (occurrenceDriverConflict(doc, graphId, target))
      return [err('occurrence.topology.definitionReferenced', 'net.connectInput: an occurrence-local link already drives this input')]
    removeDriver(def, graphId, target, tx)
    // Re-read through the tx: removeDriver may have rewritten this net's sinks.
    const current = tx.current.graphs[graphId]!.nets[params.netId]!
    tx.set(
      ['graphs', graphId, 'nets', params.netId, 'sinks'],
      [...current.sinks, target] as unknown as Json,
    )
    return []
  },
}

// ---------------------------------------------------------------------------
// net.setSource {graphId, netId, source: PortRef}
//
// Re-point the net's single source output (the UI gesture "Shift-grab the
// source pin, drop the whole fan-out on another output"). Sinks are
// untouched; one transaction, one undo step.
// ---------------------------------------------------------------------------

const netSetSource: CommandDefinition = {
  id: 'net.setSource',
  run(doc, params, tx) {
    if (!isObj(params) || typeof params.netId !== 'string' || !isPortRef(params.source))
      return [err('params.invalid', 'net.setSource: params must be {graphId, netId, source: PortRef}')]
    const def = graphOf(doc, params.graphId)
    if (!def) return [err('graph.missing', `net.setSource: unknown graph '${String(params.graphId)}'`)]
    const net = def.nets[params.netId]
    if (!net) return [err('net.missing', `net.setSource: unknown net '${params.netId}'`)]
    if (!def.nodes[params.source.node])
      return [err('node.missing', `net.setSource: unknown source node '${params.source.node}'`)]
    const source = toPortRef(params.source)
    if (samePortRef(net.source, source)) return [] // no-op
    if (net.sinks.some((s) => s.node === source.node))
      return [err('link.selfLoop', 'net.setSource: cannot source a net from a node it feeds')]
    tx.set(['graphs', params.graphId as string, 'nets', params.netId, 'source'], source as unknown as Json)
    return []
  },
}

// ---------------------------------------------------------------------------
// net.rename {graphId, netId, name}
// ---------------------------------------------------------------------------

const netRename: CommandDefinition = {
  id: 'net.rename',
  run(doc, params, tx) {
    if (!isObj(params) || typeof params.netId !== 'string')
      return [err('params.invalid', 'net.rename: params must be {graphId, netId, name}')]
    const def = graphOf(doc, params.graphId)
    if (!def) return [err('graph.missing', `net.rename: unknown graph '${String(params.graphId)}'`)]
    if (!def.nets[params.netId])
      return [err('net.missing', `net.rename: unknown net '${params.netId}'`)]
    const nameErr = netNameError(def, params.name, params.netId)
    if (nameErr) return [err('net.name', `net.rename: ${nameErr}`)]
    tx.set(['graphs', params.graphId as string, 'nets', params.netId, 'name'], (params.name as string).trim())
    return []
  },
}

// ---------------------------------------------------------------------------
// net.remove {graphId, netId}  (the whole net: source binding + every sink)
// ---------------------------------------------------------------------------

const netRemove: CommandDefinition = {
  id: 'net.remove',
  run(doc, params, tx) {
    if (!isObj(params) || typeof params.netId !== 'string')
      return [err('params.invalid', 'net.remove: params must be {graphId, netId}')]
    const def = graphOf(doc, params.graphId)
    if (!def) return [err('graph.missing', `net.remove: unknown graph '${String(params.graphId)}'`)]
    if (!def.nets[params.netId])
      return [err('net.missing', `net.remove: unknown net '${params.netId}'`)]
    removeNet(params.graphId as string, params.netId, tx)
    return []
  },
}

// ---------------------------------------------------------------------------
// net.resetView {graphId, netId, role, to?}
//
// Drops one endpoint tag's authored placement so the tag returns to its
// default spawn spot beside the owning pin. Undo restores the entry.
// ---------------------------------------------------------------------------

const netResetView: CommandDefinition = {
  id: 'net.resetView',
  run(doc, params, tx) {
    if (!isObj(params) || typeof params.netId !== 'string' ||
        (params.role !== 'source' && params.role !== 'sink'))
      return [err('params.invalid', 'net.resetView: params must be {graphId, netId, role, to?}')]
    const def = graphOf(doc, params.graphId)
    if (!def) return [err('graph.missing', `net.resetView: unknown graph '${String(params.graphId)}'`)]
    const net = def.nets[params.netId]
    if (!net) return [err('net.missing', `net.resetView: unknown net '${params.netId}'`)]
    const graphId = params.graphId as string
    const netId = params.netId
    let matches: (position: NetViewPosition) => boolean
    if (params.role === 'sink') {
      if (!isPortRef(params.to)) return [err('params.invalid', 'net.resetView: sink reset requires a PortRef to')]
      const to = toPortRef(params.to)
      if (!net.sinks.some((sink) => samePortRef(sink, to)))
        return [err('net.sinkMissing', 'net.resetView: to must reference a current sink')]
      matches = (position) => position.graphId === graphId && position.netId === netId &&
        position.role === 'sink' && samePortRef(position.to, to)
    } else {
      matches = (position) => position.graphId === graphId && position.netId === netId &&
        position.role === 'source'
    }
    const next = removeNetViewPositions(doc, matches)
    if (next === undefined)
      return [err('netView.missing', `net.resetView: net '${netId}' ${params.role} tag has no authored position`)]
    tx.set(['ext', NET_VIEWS_EXT_KEY], next)
    return []
  },
}

// ---------------------------------------------------------------------------
// view.setNetCollapsed {graphId, netId, collapsed: boolean}
//
// Collapsed nets render as endpoint tags instead of full noodles. View-only:
// compile and the document graph are unaffected.
// ---------------------------------------------------------------------------

const viewSetNetCollapsed: CommandDefinition = {
  id: 'view.setNetCollapsed',
  run(doc, params, tx) {
    if (!isObj(params) || typeof params.netId !== 'string' || typeof params.collapsed !== 'boolean')
      return [err('params.invalid', 'view.setNetCollapsed: params must be {graphId, netId, collapsed}')]
    const def = graphOf(doc, params.graphId)
    if (!def) return [err('graph.missing', `view.setNetCollapsed: unknown graph '${String(params.graphId)}'`)]
    if (!def.nets[params.netId])
      return [err('net.missing', `view.setNetCollapsed: unknown net '${params.netId}'`)]
    const graphId = params.graphId as string
    const view = doc.view.graphs[graphId]
    const current = view?.collapsedNets ?? []
    if (current.includes(params.netId) === params.collapsed) return [] // no-op
    const next = params.collapsed ? [...current, params.netId] : current.filter((n) => n !== params.netId)
    ensureViewGraph(tx, graphId)
    tx.set(['view', 'graphs', graphId, 'collapsedNets'], next)
    return []
  },
}

// ---------------------------------------------------------------------------
// view.setNetDisplay {graphId, netId, mode: 'noodle'|'tags'}
//
// Show or hide a net's wires. View-only; compile and the graph are unaffected.
// ---------------------------------------------------------------------------

const NET_DISPLAY_MODES = ['noodle', 'tags'] as const
type NetDisplayMode = (typeof NET_DISPLAY_MODES)[number]

function isNetDisplayMode(value: unknown): value is NetDisplayMode {
  return (NET_DISPLAY_MODES as readonly unknown[]).includes(value)
}

const viewSetNetDisplay: CommandDefinition = {
  id: 'view.setNetDisplay',
  run(doc, params, tx) {
    if (!isObj(params) || typeof params.netId !== 'string' || !isNetDisplayMode(params.mode))
      return [err('params.invalid', "view.setNetDisplay: params must be {graphId, netId, mode: 'noodle'|'tags'}")]
    const def = graphOf(doc, params.graphId)
    if (!def) return [err('graph.missing', `view.setNetDisplay: unknown graph '${String(params.graphId)}'`)]
    if (!def.nets[params.netId])
      return [err('net.missing', `view.setNetDisplay: unknown net '${params.netId}'`)]
    const graphId = params.graphId as string
    const netId = params.netId
    const view = doc.view.graphs[graphId]
    const currentCollapsed = view?.collapsedNets ?? []
    const wantCollapsed = params.mode !== 'noodle'
    if (currentCollapsed.includes(netId) === wantCollapsed) return [] // no-op
    ensureViewGraph(tx, graphId)
    tx.set(
      ['view', 'graphs', graphId, 'collapsedNets'],
      wantCollapsed ? [...currentCollapsed, netId] : currentCollapsed.filter((n) => n !== netId),
    )
    return []
  },
}

// ---------------------------------------------------------------------------
// view.setAllNetsDisplay {graphId, mode: 'noodle'|'tags'}
//
// Sets every net in the graph to one display mode in a single undoable
// step. Replaces the list wholesale, which also drops dangling entries.
// ---------------------------------------------------------------------------

const viewSetAllNetsDisplay: CommandDefinition = {
  id: 'view.setAllNetsDisplay',
  run(doc, params, tx) {
    if (!isObj(params) || !isNetDisplayMode(params.mode))
      return [err('params.invalid', "view.setAllNetsDisplay: params must be {graphId, mode: 'noodle'|'tags'}")]
    const def = graphOf(doc, params.graphId)
    if (!def) return [err('graph.missing', `view.setAllNetsDisplay: unknown graph '${String(params.graphId)}'`)]
    const graphId = params.graphId as string
    const netIds = Object.keys(def.nets)
    const view = doc.view.graphs[graphId]
    const currentCollapsed = view?.collapsedNets ?? []
    const nextCollapsed = params.mode === 'noodle' ? [] : netIds
    const sameSet = (a: readonly string[], b: readonly string[]): boolean => {
      if (a.length !== b.length) return false
      const set = new Set(a)
      return b.every((entry) => set.has(entry))
    }
    if (sameSet(currentCollapsed, nextCollapsed)) return [] // no-op
    ensureViewGraph(tx, graphId)
    tx.set(['view', 'graphs', graphId, 'collapsedNets'], nextCollapsed)
    return []
  },
}

// ---------------------------------------------------------------------------
// view.setNodeCollapsed {graphId, nodeIds, collapsed}
// ---------------------------------------------------------------------------

const viewSetSubgraphFrame: CommandDefinition = {
  id: 'view.setSubgraphFrame',
  history: 'omit',
  run(doc, params, tx) {
    if (!isObj(params) || typeof params.graphId !== 'string' || typeof params.nodeId !== 'string' || typeof params.open !== 'boolean')
      return [err('params.invalid', 'view.setSubgraphFrame: expected graphId, nodeId and open')]
    const node = doc.graphs[params.graphId]?.nodes[params.nodeId]
    const body = node && subgraphDefIdOf(node.type)
    if (!body || !doc.graphs[body]) return [err('subgraph.missing', 'view.setSubgraphFrame: expected a subgraph node')]
    const view = doc.view.graphs[params.graphId]?.nodes[params.nodeId]
    if (params.neighbours !== undefined && (!params.open || !isObj(params.neighbours) ||
      Object.entries(params.neighbours).some(([id, position]) => id === params.nodeId ||
        !doc.graphs[params.graphId as string]?.nodes[id] || !isVec2(position))))
      return [err('params.invalid', 'view.setSubgraphFrame: neighbours must be node positions while opening')]
    if (params.boundaryNeighbours !== undefined && (!params.open || !isObj(params.boundaryNeighbours) ||
      !doc.graphs[params.graphId]?.boundary || Object.entries(params.boundaryNeighbours).some(([side, position]) =>
        (side !== 'inputs' && side !== 'outputs') || !isVec2(position))))
      return [err('params.invalid', 'view.setSubgraphFrame: boundaryNeighbours must be panel positions while opening')]
    if ((view?.frame?.open === true) === params.open && params.neighbours === undefined && params.boundaryNeighbours === undefined) return []
    ensureViewGraph(tx, params.graphId)
    const { neighbours: previous, boundaryNeighbours: previousBoundary, ...frame } = view?.frame ?? {}
    const neighbours: Record<string, Json> = params.open ? { ...previous } : {}
    const boundaryNeighbours: Record<string, Json> = params.open ? { ...previousBoundary } : {}
    if (params.open) {
      for (const [id, position] of Object.entries(params.neighbours as Record<string, { x: number; y: number }> ?? {})) {
        const current = tx.current.view.graphs[params.graphId]?.nodes[id]
        const original = previous?.[id]?.before ?? (previous?.[id] === undefined ? current?.position : undefined)
        // Further openings keep the original placement, not an intermediate displacement.
        if (original !== undefined && original.x === position.x && original.y === position.y) delete neighbours[id]
        else neighbours[id] = { ...(original === undefined ? {} : { before: { ...original } }), after: position }
        if (current === undefined) tx.set(['view', 'graphs', params.graphId, 'nodes', id], { position })
        else tx.set(['view', 'graphs', params.graphId, 'nodes', id, 'position'], position)
      }
      for (const [side, position] of Object.entries(params.boundaryNeighbours as Record<string, { x: number; y: number }> ?? {})) {
        const boundary = tx.current.view.graphs[params.graphId]?.boundary
        const current = boundary?.[side as 'inputs' | 'outputs']
        const old = previousBoundary?.[side as 'inputs' | 'outputs']
        const original = old?.before ?? (old === undefined ? current?.position : undefined)
        if (original !== undefined && original.x === position.x && original.y === position.y) delete boundaryNeighbours[side]
        else boundaryNeighbours[side] = { ...(original === undefined ? {} : { before: { ...original } }), after: position }
        if (boundary === undefined) tx.set(['view', 'graphs', params.graphId, 'boundary'], { [side]: { position } })
        else if (current === undefined) tx.set(['view', 'graphs', params.graphId, 'boundary', side], { position })
        else tx.set(['view', 'graphs', params.graphId, 'boundary', side, 'position'], position)
      }
    } else {
      for (const [id, displaced] of Object.entries(previous ?? {})) {
        const current = tx.current.view.graphs[params.graphId]?.nodes[id]
        if (!doc.graphs[params.graphId]?.nodes[id] || current?.position?.x !== displaced.after.x ||
          current.position.y !== displaced.after.y) continue
        if (displaced.before === undefined) tx.remove(['view', 'graphs', params.graphId, 'nodes', id, 'position'])
        else tx.set(['view', 'graphs', params.graphId, 'nodes', id, 'position'], displaced.before)
      }
      for (const [side, displaced] of Object.entries(previousBoundary ?? {})) {
        const current = tx.current.view.graphs[params.graphId]?.boundary?.[side as 'inputs' | 'outputs']
        if (current?.position?.x !== displaced.after.x || current.position.y !== displaced.after.y) continue
        if (displaced.before === undefined) tx.remove(['view', 'graphs', params.graphId, 'boundary', side])
        else tx.set(['view', 'graphs', params.graphId, 'boundary', side, 'position'], displaced.before)
      }
    }
    const next = { ...frame, open: params.open, ...(Object.keys(neighbours).length === 0 ? {} : { neighbours }),
      ...(Object.keys(boundaryNeighbours).length === 0 ? {} : { boundaryNeighbours }) }
    if (view === undefined) tx.set(['view', 'graphs', params.graphId, 'nodes', params.nodeId], { frame: next })
    else tx.set(['view', 'graphs', params.graphId, 'nodes', params.nodeId, 'frame'], next)
    return []
  },
}

const viewSetNodeCollapsed: CommandDefinition = {
  id: 'view.setNodeCollapsed',
  run(doc, params, tx) {
    if (
      !isObj(params) ||
      typeof params.graphId !== 'string' ||
      !Array.isArray(params.nodeIds) ||
      params.nodeIds.length === 0 ||
      !params.nodeIds.every((nodeId) => typeof nodeId === 'string') ||
      typeof params.collapsed !== 'boolean'
    ) {
      return [err(
        'params.invalid',
        'view.setNodeCollapsed: params must be {graphId, nodeIds: [string, ...], collapsed: boolean}',
      )]
    }
    const def = graphOf(doc, params.graphId)
    if (!def) return [err('graph.missing', `view.setNodeCollapsed: unknown graph '${params.graphId}'`)]
    const nodeIds = [...new Set(params.nodeIds)]
    const missing = nodeIds.filter((nodeId) => !def.nodes[nodeId])
    if (missing.length > 0) {
      return [err('node.missing', `view.setNodeCollapsed: unknown node(s) ${missing.join(', ')}`)]
    }
    const graphId = params.graphId
    for (const nodeId of nodeIds) {
      const viewNode = doc.view.graphs[graphId]?.nodes[nodeId]
      if (viewNode?.minimizedPreviewOpen === true && (viewNode.collapsed === true) !== params.collapsed) {
        tx.remove(['view', 'graphs', graphId, 'nodes', nodeId, 'minimizedPreviewOpen'])
      }
      if (params.collapsed) {
        if (viewNode?.collapsed === true) continue
        ensureViewGraph(tx, graphId)
        if (viewNode === undefined) {
          tx.set(['view', 'graphs', graphId, 'nodes', nodeId], { collapsed: true })
        } else {
          tx.set(['view', 'graphs', graphId, 'nodes', nodeId, 'collapsed'], true)
        }
      } else if (viewNode?.collapsed === true) {
        tx.remove(['view', 'graphs', graphId, 'nodes', nodeId, 'collapsed'])
      }
    }
    return []
  },
}

// ---------------------------------------------------------------------------
// view.setNodeSize {graphId, nodeId, size: {width,height} | null, position?}
// ---------------------------------------------------------------------------

const viewSetNodeSize: CommandDefinition = {
  id: 'view.setNodeSize',
  run(doc, params, tx) {
    if (!isObj(params) || typeof params.nodeId !== 'string')
      return [err('params.invalid', 'view.setNodeSize: params must be {graphId, nodeId, size|null}')]
    const def = graphOf(doc, params.graphId)
    if (!def) return [err('graph.missing', `view.setNodeSize: unknown graph '${String(params.graphId)}'`)]
    if (!def.nodes[params.nodeId])
      return [err('node.missing', `view.setNodeSize: unknown node '${params.nodeId}'`)]
    const graphId = params.graphId as string
    const viewNode = doc.view.graphs[graphId]?.nodes[params.nodeId]
    if (params.size === null) {
      if (viewNode?.frame?.open === true) {
        for (const side of ['width', 'height', 'header'] as const)
          if (viewNode.frame[side] !== undefined) tx.remove(['view', 'graphs', graphId, 'nodes', params.nodeId, 'frame', side])
        return []
      }
      if (viewNode && 'size' in viewNode)
        tx.remove(['view', 'graphs', graphId, 'nodes', params.nodeId, 'size'])
      if (viewNode?.previewHeight !== undefined)
        tx.remove(['view', 'graphs', graphId, 'nodes', params.nodeId, 'previewHeight'])
      return []
    }
    if (!isObj(params.size) || typeof params.size.width !== 'number' || typeof params.size.height !== 'number')
      return [err('params.invalid', 'view.setNodeSize: size must be {width,height} or null')]
    if (params.previewHeight !== undefined && (typeof params.previewHeight !== 'number' ||
        !Number.isFinite(params.previewHeight) || params.previewHeight <= 0))
      return [err('params.invalid', 'view.setNodeSize: previewHeight must be positive and finite')]
    if (params.position !== undefined && !isVec2(params.position))
      return [err('params.invalid', 'view.setNodeSize: position must be {x,y}')]
    if (params.origin !== undefined && !isVec2(params.origin))
      return [err('params.invalid', 'view.setNodeSize: origin must be {x,y}')]
    if (params.header !== undefined && (!isObj(params.header) ||
        typeof params.header.x !== 'number' || !Number.isFinite(params.header.x) ||
        typeof params.header.width !== 'number' || !Number.isFinite(params.header.width) || params.header.width <= 0 ||
        typeof params.header.stripWidth !== 'number' || !Number.isFinite(params.header.stripWidth) || params.header.stripWidth < 0))
      return [err('params.invalid', 'view.setNodeSize: header must have finite x, positive width and nonnegative stripWidth')]
    if (!viewNode) {
      // A semantic node can legally lack view state (the scene paints it at
      // a fallback position). A resize commit always carries the position it
      // painted, so materialize the entry - mirroring node.move - instead of
      // rejecting a gesture the user just completed. Without a position
      // there is nothing to anchor the entry to, so that still rejects.
      if (params.position === undefined)
        return [err('node.missing', `view.setNodeSize: node '${params.nodeId}' has no view state`)]
      ensureViewGraph(tx, graphId)
      tx.set(['view', 'graphs', graphId, 'nodes', params.nodeId], {
        position: params.position,
        size: { width: params.size.width, height: params.size.height },
        ...(params.previewHeight === undefined ? {} : { previewHeight: params.previewHeight }),
      })
      return []
    }
    if (viewNode.frame?.open === true) {
      tx.set(['view', 'graphs', graphId, 'nodes', params.nodeId, 'frame', 'width'], params.size.width)
      tx.set(['view', 'graphs', graphId, 'nodes', params.nodeId, 'frame', 'height'], params.size.height)
      if (params.origin !== undefined)
        tx.set(['view', 'graphs', graphId, 'nodes', params.nodeId, 'frame', 'origin'], params.origin)
      if (params.header !== undefined)
        tx.set(['view', 'graphs', graphId, 'nodes', params.nodeId, 'frame', 'header'], params.header)
      else if (viewNode.frame.header !== undefined)
        tx.remove(['view', 'graphs', graphId, 'nodes', params.nodeId, 'frame', 'header'])
    } else {
      tx.set(['view', 'graphs', graphId, 'nodes', params.nodeId, 'size'], {
        width: params.size.width,
        height: params.size.height,
      })
      if (params.previewHeight !== undefined)
        tx.set(['view', 'graphs', graphId, 'nodes', params.nodeId, 'previewHeight'], params.previewHeight)
    }
    if (params.position !== undefined) {
      keepMovedNeighbour(tx, graphId, params.nodeId, params.position)
      tx.set(['view', 'graphs', graphId, 'nodes', params.nodeId, 'position'], params.position)
    }
    return []
  },
}

const viewInitializePreviewSize: CommandDefinition = {
  id: 'view.initializePreviewSize',
  history: 'omit',
  run(doc, params, tx, context) {
    if (isObj(params) && typeof params.graphId === 'string' && typeof params.nodeId === 'string') {
      const view = doc.view.graphs[params.graphId]?.nodes[params.nodeId]
      if (params.previewHeight === undefined ? view?.size !== undefined : view?.previewHeight !== undefined) return []
    }
    return viewSetNodeSize.run(doc, params, tx, context)
  },
}

// ---------------------------------------------------------------------------
// view.setNodeVideo {graphId, nodeId, video: {loop, muted, autoplay}}
// ---------------------------------------------------------------------------

const viewSetNodeVideo: CommandDefinition = {
  id: 'view.setNodeVideo',
  run(doc, params, tx) {
    if (!isObj(params) || typeof params.nodeId !== 'string' || !isObj(params.video) ||
        typeof params.video.loop !== 'boolean' || typeof params.video.muted !== 'boolean' ||
        typeof params.video.autoplay !== 'boolean')
      return [err('params.invalid', 'view.setNodeVideo: expected nodeId and boolean loop/muted/autoplay preferences')]
    const def = graphOf(doc, params.graphId)
    if (!def) return [err('graph.missing', 'view.setNodeVideo: unknown graph')]
    if (!def.nodes[params.nodeId]) return [err('node.missing', 'view.setNodeVideo: unknown node')]
    const graphId = params.graphId as string
    const video = { loop: params.video.loop, muted: params.video.muted, autoplay: params.video.autoplay }
    if (doc.view.graphs[graphId]?.nodes[params.nodeId]) {
      tx.set(['view', 'graphs', graphId, 'nodes', params.nodeId, 'video'], video)
    } else {
      ensureViewGraph(tx, graphId)
      tx.set(['view', 'graphs', graphId, 'nodes', params.nodeId], { video })
    }
    return []
  },
}

// ---------------------------------------------------------------------------
// view.setNodeColor {graphId, nodeId, color: string | null}
// ---------------------------------------------------------------------------

const viewSetNodeColor: CommandDefinition = {
  id: 'view.setNodeColor',
  run(doc, params, tx) {
    if (
      !isObj(params) ||
      typeof params.nodeId !== 'string' ||
      (typeof params.color !== 'string' && params.color !== null)
    )
      return [err('params.invalid', 'view.setNodeColor: params must be {graphId, nodeId, color: string|null}')]
    const def = graphOf(doc, params.graphId)
    if (!def) return [err('graph.missing', `view.setNodeColor: unknown graph '${String(params.graphId)}'`)]
    if (!def.nodes[params.nodeId])
      return [err('node.missing', `view.setNodeColor: unknown node '${params.nodeId}'`)]
    const graphId = params.graphId as string
    const viewNode = doc.view.graphs[graphId]?.nodes[params.nodeId]
    if (params.color === null) {
      if (viewNode && 'color' in viewNode)
        tx.remove(['view', 'graphs', graphId, 'nodes', params.nodeId, 'color'])
      return []
    }
    if (viewNode) {
      tx.set(['view', 'graphs', graphId, 'nodes', params.nodeId, 'color'], params.color)
    } else {
      // Position is independently optional: a semantic node without view
      // geometry already paints at the scene's deterministic fallback.
      ensureViewGraph(tx, graphId)
      tx.set(['view', 'graphs', graphId, 'nodes', params.nodeId], { color: params.color })
    }
    return []
  },
}

// ---------------------------------------------------------------------------
// view.setWidgetRepresentation
// {graphId, nodeId, inputId, representation: string | null}
//
// Pure editor/view state. Commands are schema-blind, so the caller resolves
// switchability and declared representation ids; layout safely ignores a
// stale id until a later schema refresh makes it valid again.
// ---------------------------------------------------------------------------

const viewSetWidgetRepresentation: CommandDefinition = {
  id: 'view.setWidgetRepresentation',
  run(doc, params, tx) {
    if (
      !isObj(params) ||
      typeof params.nodeId !== 'string' ||
      typeof params.inputId !== 'string' ||
      params.inputId.length === 0 ||
      (typeof params.representation !== 'string' && params.representation !== null) ||
      params.representation === ''
    ) {
      return [err(
        'params.invalid',
        'view.setWidgetRepresentation: params must be {graphId, nodeId, inputId, representation: string|null}',
      )]
    }
    const def = graphOf(doc, params.graphId)
    if (!def) return [err('graph.missing', `view.setWidgetRepresentation: unknown graph '${String(params.graphId)}'`)]
    if (!def.nodes[params.nodeId]) {
      return [err('node.missing', `view.setWidgetRepresentation: unknown node '${params.nodeId}'`)]
    }
    const graphId = params.graphId as string
    const viewNode = doc.view.graphs[graphId]?.nodes[params.nodeId]
    if (params.representation === null) {
      const views = viewNode?.views
      if (!views || !(params.inputId in views)) return []
      if (Object.keys(views).length === 1) {
        tx.remove(['view', 'graphs', graphId, 'nodes', params.nodeId, 'views'])
      } else {
        tx.remove(['view', 'graphs', graphId, 'nodes', params.nodeId, 'views', params.inputId])
      }
      return []
    }
    ensureViewGraph(tx, graphId)
    if (!viewNode) {
      tx.set(['view', 'graphs', graphId, 'nodes', params.nodeId], {
        views: { [params.inputId]: params.representation },
      })
    } else {
      if (!viewNode.views) tx.set(['view', 'graphs', graphId, 'nodes', params.nodeId, 'views'], {})
      tx.set(
        ['view', 'graphs', graphId, 'nodes', params.nodeId, 'views', params.inputId],
        params.representation,
      )
    }
    return []
  },
}

const viewAnswerListCountEstimate: CommandDefinition = {
  id: 'view.answerListCountEstimate',
  run(doc, params, tx) {
    if (!isObj(params) || typeof params.graphId !== 'string' || typeof params.nodeId !== 'string' ||
        typeof params.inputId !== 'string' || params.inputId === '' || !Array.isArray(params.instancePath) ||
        !params.instancePath.every((hop) => typeof hop === 'string') ||
        typeof params.count !== 'number' || !Number.isSafeInteger(params.count) || params.count < 0) {
      return [err('params.invalid', 'view.answerListCountEstimate: expected a count field, instance path and nonnegative whole count')]
    }
    const graph = params.instancePath.length === 0 ? doc.graphs[params.graphId]
      : graphAtInstancePath(doc, (params.instancePath as string[]).map(asNodeId))
    if (graph?.id !== params.graphId || graph.nodes[params.nodeId] === undefined)
      return [err('node.missing', 'view.answerListCountEstimate: the node occurrence is gone')]
    ensureViewGraph(tx, params.graphId)
    const view = tx.current.view.graphs[params.graphId]!.nodes[params.nodeId]
    const key = listCountAnswerKey(params.instancePath as string[], params.inputId)
    if (view?.listCountAnswers?.[key] === params.count) return []
    tx.set(['view', 'graphs', params.graphId, 'nodes', params.nodeId], {
      ...view, listCountAnswers: { ...view?.listCountAnswers, [key]: params.count },
    } as unknown as Json)
    return []
  },
}

// ---------------------------------------------------------------------------
// view.setTextBoxLines {graphId, nodeId, inputId, lines: number | null}
//
// The height of one multiline text box, in lines; a dragged edge stores
// parts of a line. Pure view state: it changes no value, wire, run, or cache
// key. Null returns the box to the height its widget declares. Layout clamps
// the stored number to the text box limits, so commands only require a
// positive number.
// ---------------------------------------------------------------------------

const viewSetTextBoxLines: CommandDefinition = {
  id: 'view.setTextBoxLines',
  run(doc, params, tx) {
    if (
      !isObj(params) ||
      typeof params.nodeId !== 'string' ||
      typeof params.inputId !== 'string' ||
      params.inputId.length === 0 ||
      (params.lines !== null && (typeof params.lines !== 'number' || !Number.isFinite(params.lines) || params.lines <= 0))
    ) {
      return [err(
        'params.invalid',
        'view.setTextBoxLines: params must be {graphId, nodeId, inputId, lines: positive number|null}',
      )]
    }
    const def = graphOf(doc, params.graphId)
    if (!def) return [err('graph.missing', `view.setTextBoxLines: unknown graph '${String(params.graphId)}'`)]
    if (!def.nodes[params.nodeId]) {
      return [err('node.missing', `view.setTextBoxLines: unknown node '${params.nodeId}'`)]
    }
    const graphId = params.graphId as string
    const viewNode = doc.view.graphs[graphId]?.nodes[params.nodeId]
    if (params.lines === null) {
      const textLines = viewNode?.textLines
      if (!textLines || !(params.inputId in textLines)) return []
      if (Object.keys(textLines).length === 1) {
        tx.remove(['view', 'graphs', graphId, 'nodes', params.nodeId, 'textLines'])
      } else {
        tx.remove(['view', 'graphs', graphId, 'nodes', params.nodeId, 'textLines', params.inputId])
      }
      return []
    }
    ensureViewGraph(tx, graphId)
    if (!viewNode) {
      tx.set(['view', 'graphs', graphId, 'nodes', params.nodeId], {
        textLines: { [params.inputId]: params.lines },
      })
    } else {
      if (!viewNode.textLines) tx.set(['view', 'graphs', graphId, 'nodes', params.nodeId, 'textLines'], {})
      tx.set(['view', 'graphs', graphId, 'nodes', params.nodeId, 'textLines', params.inputId], params.lines)
    }
    return []
  },
}

// ---------------------------------------------------------------------------
// view.setPreviewFolded {graphId, nodeId, folded: boolean}
//
// Folds or opens a node's preview under its caption row. Pure view state.
// An open node keeps its own choice; a minimized node starts folded and
// keeps an opened preview only until it is minimized or restored again.
// ---------------------------------------------------------------------------

const viewSetPreviewFolded: CommandDefinition = {
  id: 'view.setPreviewFolded',
  run(doc, params, tx) {
    if (!isObj(params) || typeof params.nodeId !== 'string' || typeof params.folded !== 'boolean') {
      return [err('params.invalid', 'view.setPreviewFolded: params must be {graphId, nodeId, folded: boolean}')]
    }
    const def = graphOf(doc, params.graphId)
    if (!def) return [err('graph.missing', `view.setPreviewFolded: unknown graph '${String(params.graphId)}'`)]
    if (!def.nodes[params.nodeId]) {
      return [err('node.missing', `view.setPreviewFolded: unknown node '${params.nodeId}'`)]
    }
    const graphId = params.graphId as string
    const viewNode = doc.view.graphs[graphId]?.nodes[params.nodeId]
    const key = viewNode?.collapsed === true ? 'minimizedPreviewOpen' : 'previewFolded'
    const stored = key === 'minimizedPreviewOpen' ? !params.folded : params.folded
    if (viewNode?.[key] === stored) return []
    if (!stored && key === 'minimizedPreviewOpen') {
      tx.remove(['view', 'graphs', graphId, 'nodes', params.nodeId, key])
      return []
    }
    ensureViewGraph(tx, graphId)
    if (!viewNode) {
      tx.set(['view', 'graphs', graphId, 'nodes', params.nodeId], { [key]: stored })
    } else {
      tx.set(['view', 'graphs', graphId, 'nodes', params.nodeId, key], stored)
    }
    return []
  },
}

// ---------------------------------------------------------------------------
// view.moveBoundaryNode {graphId, side: 'inputs'|'outputs', position: {x,y}}
//
// Positions a boundary pseudo-node (the node-like Inputs/Outputs panel shown
// while editing a subgraph definition). The panels themselves are DERIVED
// from GraphDef.boundary at scene-build time; only their geometry persists.
// ---------------------------------------------------------------------------

const viewMoveBoundaryNode: CommandDefinition = {
  id: 'view.moveBoundaryNode',
  run(doc, params, tx) {
    if (!isObj(params) || (params.side !== 'inputs' && params.side !== 'outputs') || !isVec2(params.position))
      return [err('params.invalid', "view.moveBoundaryNode: params must be {graphId, side: 'inputs'|'outputs', position: {x,y}}")]
    const def = graphOf(doc, params.graphId)
    if (!def) return [err('graph.missing', `view.moveBoundaryNode: unknown graph '${String(params.graphId)}'`)]
    if (!def.boundary)
      return [err('boundary.missing', `view.moveBoundaryNode: graph '${def.id}' has no boundary (not a subgraph definition)`)]
    const graphId = params.graphId as string
    ensureViewGraph(tx, graphId)
    const position = { x: params.position.x, y: params.position.y }
    keepMovedNeighbour(tx, graphId, params.side, position, true)
    if (tx.current.view.graphs[graphId]?.boundary?.[params.side]) {
      tx.set(['view', 'graphs', graphId, 'boundary', params.side, 'position'], position)
    } else if (tx.current.view.graphs[graphId]?.boundary) {
      tx.set(['view', 'graphs', graphId, 'boundary', params.side], { position })
    } else {
      tx.set(['view', 'graphs', graphId, 'boundary'], { [params.side]: { position } })
    }
    return []
  },
}

// ---------------------------------------------------------------------------
// view.setSectionCollapsed {graphId, nodeId, sectionId, collapsed: boolean | null}
//
// Sets (or with null, clears) the per-node collapse OVERRIDE for a schema
// section. Section ids live in schemas, which commands cannot resolve, so
// any non-empty id is accepted; layout simply ignores overrides that match
// no declared section.
// ---------------------------------------------------------------------------

const viewSetSectionCollapsed: CommandDefinition = {
  id: 'view.setSectionCollapsed',
  run(doc, params, tx) {
    if (
      !isObj(params) ||
      (typeof params.nodeId !== 'string' && params.inputsPanel !== true) ||
      typeof params.sectionId !== 'string' ||
      params.sectionId.length === 0 ||
      (typeof params.collapsed !== 'boolean' && params.collapsed !== null)
    ) {
      return [
        err(
          'params.invalid',
          'view.setSectionCollapsed: params must be {graphId, nodeId, sectionId, collapsed: boolean|null}',
        ),
      ]
    }
    const def = graphOf(doc, params.graphId)
    if (!def) return [err('graph.missing', `view.setSectionCollapsed: unknown graph '${String(params.graphId)}'`)]
    if (params.inputsPanel === true) return setEditorViewEntry(doc, tx, 'view.setSectionCollapsed',
      { ...params, valueKey: params.sectionId }, 'sections', params.collapsed === null ? null : { collapsed: params.collapsed })
    if (typeof params.nodeId !== 'string') return [err('params.invalid', 'view.setSectionCollapsed: nodeId must be a string')]
    if (!def.nodes[params.nodeId])
      return [err('node.missing', `view.setSectionCollapsed: unknown node '${params.nodeId}'`)]
    const graphId = params.graphId as string
    const viewNode = doc.view.graphs[graphId]?.nodes[params.nodeId]
    if (params.collapsed === null) {
      const sections = viewNode?.sections
      if (!sections || !(params.sectionId in sections)) return [] // clearing an absent override is a no-op
      if (Object.keys(sections).length === 1) {
        tx.remove(['view', 'graphs', graphId, 'nodes', params.nodeId, 'sections'])
      } else {
        tx.remove(['view', 'graphs', graphId, 'nodes', params.nodeId, 'sections', params.sectionId])
      }
      return []
    }
    if (!viewNode) {
      ensureViewGraph(tx, graphId)
      tx.set(['view', 'graphs', graphId, 'nodes', params.nodeId], {
        sections: { [params.sectionId]: { collapsed: params.collapsed } },
      })
      return []
    }
    if (!viewNode.sections) {
      tx.set(['view', 'graphs', graphId, 'nodes', params.nodeId, 'sections'], {})
    }
    tx.set(['view', 'graphs', graphId, 'nodes', params.nodeId, 'sections', params.sectionId], {
      collapsed: params.collapsed,
    })
    return []
  },
}

const viewSetLineFolded: CommandDefinition = {
  id: 'view.setLineFolded',
  run(doc, params, tx) {
    if (
      !isObj(params) || typeof params.nodeId !== 'string' ||
      typeof params.lineKey !== 'string' || params.lineKey.length === 0 ||
      typeof params.folded !== 'boolean'
    ) return [err('params.invalid', 'view.setLineFolded: params must be {graphId, nodeId, lineKey, folded: boolean}')]
    const def = graphOf(doc, params.graphId)
    if (!def) return [err('graph.missing', `view.setLineFolded: unknown graph '${String(params.graphId)}'`)]
    const graphId = params.graphId as string
    const nodeId = params.nodeId
    const view = doc.view.graphs[graphId]?.nodes[nodeId]
    if (!def.nodes[nodeId] || !view) return [err('node.missing', `view.setLineFolded: unknown placed node '${nodeId}'`)]
    if (!view.lines) tx.set(['view', 'graphs', graphId, 'nodes', nodeId, 'lines'], {})
    tx.set(['view', 'graphs', graphId, 'nodes', nodeId, 'lines', params.lineKey], { folded: params.folded })
    return []
  },
}

/**
 * Set, or with null clear, one editor's fold or picture height. The editor
 * is a node's, by value key, or the Inputs panel's (`inputsPanel: true`), by
 * field value key. Per-key records are removed when their last entry goes. Value keys live in
 * schemas, which commands cannot resolve, so any non-empty key is accepted.
 */
function setEditorViewEntry(
  doc: WorkflowDocument,
  tx: Parameters<CommandDefinition['run']>[2],
  id: string,
  params: JsonObject,
  record: 'editors' | 'pictureHeights' | 'histogramVisibility' | 'sections',
  entry: Json | null,
): readonly Diagnostic[] {
  const def = graphOf(doc, params.graphId)
  if (!def) return [err('graph.missing', `${id}: unknown graph '${String(params.graphId)}'`)]
  const graphId = params.graphId as string
  const valueKey = params.valueKey as string
  let owner: Readonly<Partial<Record<typeof record, Readonly<Record<string, Json>>>>> | undefined
  let ownerPath: string[]
  if (params.inputsPanel === true) {
    if (!def.boundary) return [err('graph.notSubgraph', `${id}: graph '${graphId}' has no Inputs panel`)]
    owner = doc.view.graphs[graphId]?.inputsPanel
    ownerPath = ['view', 'graphs', graphId, 'inputsPanel']
  } else {
    const nodeId = params.nodeId as string
    if (!def.nodes[nodeId]) return [err('node.missing', `${id}: unknown node '${nodeId}'`)]
    owner = doc.view.graphs[graphId]?.nodes[nodeId]
    ownerPath = ['view', 'graphs', graphId, 'nodes', nodeId]
  }
  const path = [...ownerPath, record]
  if (entry === null) {
    const entries = owner?.[record]
    if (!entries || !(valueKey in entries)) return []
    tx.remove(Object.keys(entries).length === 1 ? path : [...path, valueKey])
    return []
  }
  ensureViewGraph(tx, graphId)
  if (!owner) tx.set(ownerPath, { [record]: { [valueKey]: entry } })
  else {
    if (!owner[record]) tx.set(path, {})
    tx.set([...path, valueKey], entry)
  }
  return []
}

const EDITOR_TARGET = '{graphId, nodeId, valueKey} | {graphId, inputsPanel: true, valueKey}'

const hasEditorTarget = (params: Json | undefined): params is JsonObject =>
  isObj(params) && (typeof params.nodeId === 'string' || params.inputsPanel === true) &&
    typeof params.valueKey === 'string' && params.valueKey.length > 0

// ---------------------------------------------------------------------------
// view.setEditorUnfolded {graphId, nodeId, valueKey, unfolded: boolean | null}
//   or {graphId, inputsPanel: true, valueKey, unfolded}
//
// Folds or unfolds an editor shown in a node or on the Inputs panel. A node's
// is a per-node OVERRIDE of the declaration's starting state; null clears it,
// which on the Inputs panel means folded.
// ---------------------------------------------------------------------------

const viewSetEditorUnfolded: CommandDefinition = {
  id: 'view.setEditorUnfolded',
  run(doc, params, tx) {
    if (!hasEditorTarget(params) || (typeof params.unfolded !== 'boolean' && params.unfolded !== null)) {
      return [err('params.invalid', `view.setEditorUnfolded: params must be ${EDITOR_TARGET} with unfolded: boolean|null`)]
    }
    return setEditorViewEntry(doc, tx, 'view.setEditorUnfolded', params, 'editors',
      params.unfolded === null ? null : { unfolded: params.unfolded })
  },
}

const viewSetHistogramVisible: CommandDefinition = {
  id: 'view.setHistogramVisible',
  run(doc, params, tx) {
    if (!hasEditorTarget(params) || params.inputsPanel === true || typeof params.visible !== 'boolean') {
      return [err('params.invalid', 'view.setHistogramVisible: params must be {graphId, nodeId, valueKey, visible: boolean}')]
    }
    return setEditorViewEntry(doc, tx, 'view.setHistogramVisible', params, 'histogramVisibility', params.visible)
  },
}

// ---------------------------------------------------------------------------
// view.setPictureHeight {graphId, nodeId, valueKey, height: positive integer | null}
//   or {graphId, inputsPanel: true, valueKey, height}
//
// Keeps the height an unfolded editor's picture was dragged to; null returns
// it to the editor's own height. Layout clamps the stored number.
// ---------------------------------------------------------------------------

const viewSetPictureHeight: CommandDefinition = {
  id: 'view.setPictureHeight',
  run(doc, params, tx) {
    if (!hasEditorTarget(params) || (params.height !== null &&
      (typeof params.height !== 'number' || !Number.isInteger(params.height) || params.height < 1))) {
      return [err('params.invalid', `view.setPictureHeight: params must be ${EDITOR_TARGET} with height: positive integer|null`)]
    }
    return setEditorViewEntry(doc, tx, 'view.setPictureHeight', params, 'pictureHeights', params.height)
  },
}

// ---------------------------------------------------------------------------
// Groups and their persisted membership are pure view state. All group
// commands live entirely in the view tree - creating/moving/deleting a
// group never touches semantic state or the semantic hash.
// ---------------------------------------------------------------------------

const isBounds = (
  v: Json | undefined,
): v is JsonObject & { x: number; y: number; width: number; height: number } =>
  isObj(v) &&
  typeof v.x === 'number' &&
  typeof v.y === 'number' &&
  typeof v.width === 'number' &&
  typeof v.height === 'number'

const groupOf = (doc: WorkflowDocument, graphId: string, groupId: unknown) =>
  typeof groupId === 'string' ? doc.view.graphs[graphId]?.groups?.[groupId] : undefined

// ---------------------------------------------------------------------------
// view.createGroup {graphId, title, bounds, color?}
// ---------------------------------------------------------------------------

const viewCreateGroup: CommandDefinition = {
  id: 'view.createGroup',
  run(doc, params, tx) {
    if (!isObj(params) || typeof params.title !== 'string' || !isBounds(params.bounds))
      return [err('params.invalid', 'view.createGroup: params must be {graphId, title, bounds, color?}')]
    if (params.bounds.width <= 0 || params.bounds.height <= 0)
      return [err('params.invalid', 'view.createGroup: bounds must have positive width and height')]
    const def = graphOf(doc, params.graphId)
    if (!def) return [err('graph.missing', `view.createGroup: unknown graph '${String(params.graphId)}'`)]
    const graphId = params.graphId as string

    // Never-reuse ids (FR1): group ids outlive their groups in surface
    // bindings (a mode panel keeps a removed group's binding as visibly
    // broken), so a reminted id would silently retarget that binding onto
    // an unrelated group. groupAllocationFloor is the shared allocation
    // authority (persisted cursor + live keys + binding-referenced ids;
    // see group-alloc.ts) - clipboard paste allocates from the same floor.
    // The cursor path is allocation-monotonic in DocumentStore.replay
    // (structurally too: undoing the create that materialized the view
    // graph leaves a cursor skeleton), so undo never rewinds it.
    const existing = doc.view.graphs[graphId]?.groups ?? {}
    const n = groupAllocationFloor(doc, graphId)
    // Exhaustion guard (CO7/FR1): an unsafe cursor would stop incrementing
    // and turn tx.set's add-or-replace into silent group overwrites.
    if (!Number.isSafeInteger(n) || !Number.isSafeInteger(n + 1))
      return [err('group.exhausted', 'view.createGroup: group id cursor exhausted')]
    const id = `grp${n}`
    // Terminal collision (CO7): with grp<MAX-1> AND grp<MAX> both present,
    // the scan lands on the skipped key's exact id. tx.set would replace it
    // silently - reject instead; overwriting an existing group is never OK.
    if (Object.hasOwn(existing, id))
      return [err('group.exhausted', `view.createGroup: group id space exhausted ('${id}' already exists)`)]
    ensureViewGraph(tx, graphId)
    tx.set(['view', 'graphs', graphId, 'groupSeq'], n + 1)
    if (!tx.current.view.graphs[graphId]?.groups) tx.set(['view', 'graphs', graphId, 'groups'], {})
    tx.set(['view', 'graphs', graphId, 'groups', id], {
      id,
      title: params.title,
      bounds: { ...params.bounds },
      ...(typeof params.color === 'string' ? { color: params.color } : {}),
    })
    return []
  },
}

// ---------------------------------------------------------------------------
// view.moveGroup {graphId, groupId, bounds, positions, reroutes?, boundary?}
//
// One undo step per group drag: the group's new origin plus the final
// positions of its persisted descendants.
// ---------------------------------------------------------------------------

const viewMoveGroup: CommandDefinition = {
  id: 'view.moveGroup',
  run(doc, params, tx) {
    if (!isObj(params) || typeof params.groupId !== 'string' || !isVec2(params.bounds) || !isObj(params.positions))
      return [err('params.invalid', 'view.moveGroup: params must be {graphId, groupId, bounds: {x,y}, positions}')]
    const groupId = params.groupId
    const bounds = params.bounds
    let nodePositions = params.positions
    const def = graphOf(doc, params.graphId)
    if (!def) return [err('graph.missing', `view.moveGroup: unknown graph '${String(params.graphId)}'`)]
    const graphId = params.graphId as string
    const group = groupOf(doc, graphId, params.groupId)
    if (!group) return [err('group.missing', `view.moveGroup: unknown group '${params.groupId}'`)]

    const membership = doc.view.graphs[graphId]?.groupMembership
    if (membership !== undefined) {
      const dx = params.bounds.x - group.bounds.x
      const dy = params.bounds.y - group.bounds.y
      const view = doc.view.graphs[graphId]!
      const supplied = { nodes: params.positions, reroutes: params.reroutes, groups: params.groups, boundary: params.boundary }
      const carried: Record<string, JsonObject> = {}
      for (const kind of ['nodes', 'reroutes', 'groups', 'boundary'] as const) {
        const positions = supplied[kind]
        if (positions !== undefined && (!isObj(positions) || Object.values(positions).some((position) => !isVec2(position))))
          return [err('params.invalid', `view.moveGroup: ${kind} must be a positions map`)]
        const next: Record<string, Json> = {}
        for (const id of Object.keys(membership[kind])) {
          if (!belongsToGroup(membership, kind, id, groupId)) continue
          const position = kind === 'groups' ? view.groups?.[id]?.bounds
            : kind === 'boundary' ? view.boundary?.[id as 'inputs' | 'outputs']?.position
              : view[kind]?.[id]?.position
          // Persisted membership owns the move. Captured positions supply only
          // layout defaults that have not yet been written to the document.
          const fallback = isObj(positions) ? positions[id] : undefined
          if (position === undefined && !isVec2(fallback))
            return [err('params.invalid', `view.moveGroup: missing position for ${kind} '${id}'`)]
          next[id] = position === undefined ? fallback! : {
            x: Math.round((position.x + dx) * 100) / 100,
            y: Math.round((position.y + dy) * 100) / 100,
          }
        }
        carried[kind] = next
      }
      nodePositions = carried.nodes!
      params = { ...params, positions: carried.nodes!, reroutes: carried.reroutes!, groups: carried.groups!, boundary: carried.boundary! }
    }

    tx.set(['view', 'graphs', graphId, 'groups', groupId, 'bounds'], {
      ...group.bounds,
      x: bounds.x,
      y: bounds.y,
    })
    if (params.groups !== undefined) {
      if (!isObj(params.groups)) return [err('params.invalid', 'view.moveGroup: groups must be a positions map')]
      for (const [id, pos] of Object.entries(params.groups)) {
        const child = groupOf(doc, graphId, id)
        if (!child || !isVec2(pos)) return [err('params.invalid', 'view.moveGroup: invalid child group position')]
        tx.set(['view', 'graphs', graphId, 'groups', id, 'bounds'], { ...child.bounds, x: pos.x, y: pos.y })
      }
    }
    for (const [nodeId, pos] of Object.entries(nodePositions)) {
      if (!def.nodes[nodeId]) return [err('node.missing', `view.moveGroup: unknown node '${nodeId}'`)]
      if (!isVec2(pos)) return [err('params.invalid', `view.moveGroup: position for '${nodeId}' must be {x,y}`)]
      keepMovedNeighbour(tx, graphId, nodeId, pos)
      const existing = tx.current.view.graphs[graphId]?.nodes[nodeId]
      if (existing) {
        tx.set(['view', 'graphs', graphId, 'nodes', nodeId, 'position'], { x: pos.x, y: pos.y })
      } else {
        tx.set(['view', 'graphs', graphId, 'nodes', nodeId], { position: { x: pos.x, y: pos.y } })
      }
    }
    if (params.reroutes !== undefined) {
      if (!isObj(params.reroutes)) return [err('params.invalid', 'view.moveGroup: reroutes must be a positions map')]
      ensureViewReroutes(tx, graphId)
      for (const [id, pos] of Object.entries(params.reroutes)) {
        if (!def.reroutes[id]) return [err('reroute.missing', `view.moveGroup: unknown reroute '${id}'`)]
        if (!isVec2(pos)) return [err('params.invalid', `view.moveGroup: position for reroute '${id}' must be {x,y}`)]
        tx.set(['view', 'graphs', graphId, 'reroutes', id, 'position'], { x: pos.x, y: pos.y })
      }
    }
    if (params.boundary !== undefined) {
      if (!isObj(params.boundary)) return [err('params.invalid', 'view.moveGroup: boundary must be a positions map')]
      for (const [side, pos] of Object.entries(params.boundary)) {
        if ((side !== 'inputs' && side !== 'outputs') || !isVec2(pos))
          return [err('params.invalid', 'view.moveGroup: boundary positions must be inputs/outputs {x,y}')]
        keepMovedNeighbour(tx, graphId, side, pos, true)
        tx.set(['view', 'graphs', graphId, 'boundary', side, 'position'], { x: pos.x, y: pos.y })
      }
    }
    return []
  },
}

// ---------------------------------------------------------------------------
// view.setGroupBounds {graphId, groupId, bounds}  (resize)
// ---------------------------------------------------------------------------

const viewSetGroupBounds: CommandDefinition = {
  id: 'view.setGroupBounds',
  run(doc, params, tx) {
    if (!isObj(params) || typeof params.groupId !== 'string' || !isBounds(params.bounds))
      return [err('params.invalid', 'view.setGroupBounds: params must be {graphId, groupId, bounds}')]
    if (params.bounds.width <= 0 || params.bounds.height <= 0)
      return [err('params.invalid', 'view.setGroupBounds: bounds must have positive width and height')]
    const def = graphOf(doc, params.graphId)
    if (!def) return [err('graph.missing', `view.setGroupBounds: unknown graph '${String(params.graphId)}'`)]
    const graphId = params.graphId as string
    if (!groupOf(doc, graphId, params.groupId))
      return [err('group.missing', `view.setGroupBounds: unknown group '${params.groupId}'`)]
    tx.set(['view', 'graphs', graphId, 'groups', params.groupId, 'bounds'], { ...params.bounds })
    return []
  },
}

// ---------------------------------------------------------------------------
// Group header actions
// ---------------------------------------------------------------------------

const viewToggleGroupFold: CommandDefinition = {
  id: 'view.toggleGroupFold',
  run(doc, params, tx) {
    if (!isObj(params) || typeof params.graphId !== 'string' || typeof params.groupId !== 'string')
      return [err('params.invalid', 'view.toggleGroupFold: expected graphId and groupId')]
    const group = groupOf(doc, params.graphId, params.groupId)
    if (!group) return [err('group.missing', `Unknown group '${params.groupId}'`)]
    tx.set(['view', 'graphs', params.graphId, 'groups', params.groupId, 'folded'], !group.folded)
    return []
  },
}

const viewSetGroupTitle: CommandDefinition = {
  id: 'view.setGroupTitle',
  run(doc, params, tx) {
    if (!isObj(params) || typeof params.groupId !== 'string' || typeof params.title !== 'string')
      return [err('params.invalid', 'view.setGroupTitle: params must be {graphId, groupId, title}')]
    const def = graphOf(doc, params.graphId)
    if (!def) return [err('graph.missing', `view.setGroupTitle: unknown graph '${String(params.graphId)}'`)]
    const graphId = params.graphId as string
    if (!groupOf(doc, graphId, params.groupId))
      return [err('group.missing', `view.setGroupTitle: unknown group '${params.groupId}'`)]
    tx.set(['view', 'graphs', graphId, 'groups', params.groupId, 'title'], params.title)
    return []
  },
}

// ---------------------------------------------------------------------------
// view.setGroupColor {graphId, groupId, color: string | null}
// ---------------------------------------------------------------------------

const viewSetGroupColor: CommandDefinition = {
  id: 'view.setGroupColor',
  run(doc, params, tx) {
    if (
      !isObj(params) ||
      typeof params.groupId !== 'string' ||
      (typeof params.color !== 'string' && params.color !== null)
    )
      return [err('params.invalid', 'view.setGroupColor: params must be {graphId, groupId, color: string|null}')]
    const def = graphOf(doc, params.graphId)
    if (!def) return [err('graph.missing', `view.setGroupColor: unknown graph '${String(params.graphId)}'`)]
    const graphId = params.graphId as string
    const group = groupOf(doc, graphId, params.groupId)
    if (!group) return [err('group.missing', `view.setGroupColor: unknown group '${params.groupId}'`)]
    if (params.color === null) {
      if ('color' in group) tx.remove(['view', 'graphs', graphId, 'groups', params.groupId, 'color'])
      return []
    }
    tx.set(['view', 'graphs', graphId, 'groups', params.groupId, 'color'], params.color)
    return []
  },
}

// ---------------------------------------------------------------------------
// view.removeGroup {graphId, groupId}  (children are released, never deleted)
// ---------------------------------------------------------------------------

const viewRemoveGroup: CommandDefinition = {
  id: 'view.removeGroup',
  run(doc, params, tx) {
    if (!isObj(params) || typeof params.groupId !== 'string')
      return [err('params.invalid', 'view.removeGroup: params must be {graphId, groupId}')]
    const def = graphOf(doc, params.graphId)
    if (!def) return [err('graph.missing', `view.removeGroup: unknown graph '${String(params.graphId)}'`)]
    const graphId = params.graphId as string
    if (!groupOf(doc, graphId, params.groupId))
      return [err('group.missing', `view.removeGroup: unknown group '${params.groupId}'`)]
    // FR1: persist the allocation high-water BEFORE removing - in a
    // pre-cursor document the removed key may be the only allocation
    // evidence, and without this a later create would remint its id onto
    // an unrelated group (silently retargeting any surface binding that
    // still names it). groupAllocationFloor is the ONE parser of grpN
    // evidence (the removed key is still live here, so it contributes);
    // a non-canonical key like 'grp00' contributes nothing - it can never
    // collide with a minted id.
    const floor = groupAllocationFloor(doc, graphId)
    const cur = doc.view.graphs[graphId]?.groupSeq
    if (floor > 0 && floor !== cur) tx.set(['view', 'graphs', graphId, 'groupSeq'], floor)
    tx.remove(['view', 'graphs', graphId, 'groups', params.groupId])
    return []
  },
}

// ---------------------------------------------------------------------------
// view.setBookmark {slot, graphStack, instancePath, view}
//
// RTS-style numbered camera shortcut. The whole navigation context is
// validated against the CURRENT document at save time: the stack must start
// at the root, every definition must exist, and each instancePath step must
// be a node of the enclosing graph instantiating the next definition - so a
// stored bookmark is coherent at birth. (Later edits can still orphan it;
// jump-time revalidation is the consumer's job.) Pure view state.
// ---------------------------------------------------------------------------

const isBookmarkSlot = (v: Json | undefined): v is number =>
  typeof v === 'number' && Number.isInteger(v) && v >= 1 && v <= 10

const viewSetBookmark: CommandDefinition = {
  id: 'view.setBookmark',
  run(doc, params, tx) {
    if (
      !isObj(params) ||
      !isBookmarkSlot(params.slot) ||
      !Array.isArray(params.graphStack) ||
      !Array.isArray(params.instancePath)
    )
      return [err('params.invalid', 'view.setBookmark: params must be {slot: 1..10, graphStack, instancePath, view}')]
    const rawView = params.view
    if (!isObj(rawView) ||
      typeof rawView.x !== 'number' ||
      typeof rawView.y !== 'number' ||
      typeof rawView.width !== 'number' ||
      typeof rawView.height !== 'number' ||
      !Number.isFinite(rawView.x) ||
      !Number.isFinite(rawView.y) ||
      !Number.isFinite(rawView.width) ||
      !Number.isFinite(rawView.height) ||
      rawView.width <= 0 ||
      rawView.height <= 0
    ) return [err('params.invalid', 'view.setBookmark: view must be {x, y, width > 0, height > 0}')]
    const camera: JsonObject = { view: { x: rawView.x, y: rawView.y, width: rawView.width, height: rawView.height } }
    const stack = params.graphStack
    const path = params.instancePath
    if (stack.length < 1 || stack.some((g) => typeof g !== 'string'))
      return [err('params.invalid', 'view.setBookmark: graphStack must be a nonempty string array')]
    if (path.length !== stack.length - 1 || path.some((n) => typeof n !== 'string'))
      return [err('params.invalid', 'view.setBookmark: instancePath must have one entry per graphStack step beyond the root')]
    if (stack[0] !== doc.root)
      return [err('bookmark.invalid', `view.setBookmark: graphStack must start at the root '${doc.root}'`)]
    for (let i = 0; i < stack.length; i++) {
      const gid = stack[i] as string
      const def = doc.graphs[gid]
      if (!def) return [err('graph.missing', `view.setBookmark: unknown graph '${gid}'`)]
      if (i < path.length) {
        const nodeId = path[i] as string
        const node = def.nodes[nodeId]
        if (!node)
          return [err('bookmark.invalid', `view.setBookmark: instancePath node '${nodeId}' not in graph '${gid}'`)]
        if (subgraphDefIdOf(node.type) !== stack[i + 1])
          return [
            err('bookmark.invalid', `view.setBookmark: node '${nodeId}' does not instantiate '${String(stack[i + 1])}'`),
          ]
      }
    }
    if (!tx.current.view.bookmarks) tx.set(['view', 'bookmarks'], {})
    tx.set(['view', 'bookmarks', String(params.slot)], {
      graphStack: [...stack],
      instancePath: [...path],
      ...camera,
    })
    return []
  },
}

// ---------------------------------------------------------------------------
// view.clearBookmark {slot}
// ---------------------------------------------------------------------------

const viewClearBookmark: CommandDefinition = {
  id: 'view.clearBookmark',
  run(doc, params, tx) {
    if (!isObj(params) || !isBookmarkSlot(params.slot))
      return [err('params.invalid', 'view.clearBookmark: params must be {slot: 1..10}')]
    if (!doc.view.bookmarks?.[String(params.slot)])
      return [err('bookmark.missing', `view.clearBookmark: no bookmark in slot ${params.slot}`)]
    tx.remove(['view', 'bookmarks', String(params.slot)])
    return []
  },
}

// ---------------------------------------------------------------------------
// Reroutes: structural junction vertices (topology in graphs[*].reroutes,
// geometry in view.graphs[*].reroutes). All edits are atomic transactions.
// ---------------------------------------------------------------------------

/** Ensure view.graphs[graphId].reroutes exists before writing under it. */
function ensureViewReroutes(tx: TransactionBuilder, graphId: string): void {
  const view = tx.current.view.graphs[graphId]
  if (!view) tx.set(['view', 'graphs', graphId], { nodes: {}, reroutes: {} })
  else if (!view.reroutes) tx.set(['view', 'graphs', graphId, 'reroutes'], {})
}

// ---------------------------------------------------------------------------
// reroute.add {graphId, position}  (free-floating; connect by dragging)
// ---------------------------------------------------------------------------

const rerouteAdd: CommandDefinition = {
  id: 'reroute.add',
  run(doc, params, tx) {
    if (!isObj(params) || !isVec2(params.position))
      return [err('params.invalid', 'reroute.add: params must be {graphId, position}')]
    const def = graphOf(doc, params.graphId)
    if (!def) return [err('graph.missing', `reroute.add: unknown graph '${String(params.graphId)}'`)]
    const graphId = params.graphId as string
    const id = allocateOne(tx, graphId, def, 'r')
    tx.set(['graphs', graphId, 'reroutes', id], { id })
    ensureViewReroutes(tx, graphId)
    tx.set(['view', 'graphs', graphId, 'reroutes', id], {
      position: { x: params.position.x, y: params.position.y },
    })
    return []
  },
}

// ---------------------------------------------------------------------------
// reroute.insert {graphId, linkId, position}
//
// Split an existing link at a point: ONE undo step for the "double-click a
// noodle" gesture. The original link is replaced by upstream -> reroute ->
// downstream; the original ext rides the downstream (consumer-side) segment.
// Works on any link, including segments between reroutes (chains).
// ---------------------------------------------------------------------------

const rerouteInsert: CommandDefinition = {
  id: 'reroute.insert',
  run(doc, params, tx) {
    if (!isObj(params) || typeof params.linkId !== 'string' || !isVec2(params.position))
      return [err('params.invalid', 'reroute.insert: params must be {graphId, linkId, position}')]
    const def = graphOf(doc, params.graphId)
    if (!def) return [err('graph.missing', `reroute.insert: unknown graph '${String(params.graphId)}'`)]
    const graphId = params.graphId as string
    const link = def.links[params.linkId]
    if (!link) return [err('link.missing', `reroute.insert: unknown link '${params.linkId}'`)]

    const alloc = graphAllocator(tx, graphId, def)
    const rerouteId = alloc.mint('r')
    const upId = alloc.mint('l')
    const downId = alloc.mint('l')
    alloc.commit()
    removeDefinitionLink(graphId, params.linkId, tx)
    tx.set(['graphs', graphId, 'reroutes', rerouteId], { id: rerouteId })
    tx.set(['graphs', graphId, 'links', upId], {
      id: upId,
      from: link.from,
      to: { reroute: rerouteId },
    } as unknown as Json)
    tx.set(['graphs', graphId, 'links', downId], {
      id: downId,
      from: { reroute: rerouteId },
      to: link.to,
      ...(link.ext ? { ext: link.ext } : {}),
    } as unknown as Json)
    ensureViewReroutes(tx, graphId)
    tx.set(['view', 'graphs', graphId, 'reroutes', rerouteId], {
      position: { x: params.position.x, y: params.position.y },
    })
    return []
  },
}

// ---------------------------------------------------------------------------
// reroute.move {graphId, positions: {rerouteId: {x,y}}}  (one undo step per drag)
// ---------------------------------------------------------------------------

const rerouteMove: CommandDefinition = {
  id: 'reroute.move',
  run(doc, params, tx) {
    if (!isObj(params) || !isObj(params.positions))
      return [err('params.invalid', 'reroute.move: params must be {graphId, positions}')]
    const def = graphOf(doc, params.graphId)
    if (!def) return [err('graph.missing', `reroute.move: unknown graph '${String(params.graphId)}'`)]
    const graphId = params.graphId as string
    ensureViewReroutes(tx, graphId)
    for (const [rerouteId, pos] of Object.entries(params.positions)) {
      if (!def.reroutes[rerouteId])
        return [err('reroute.missing', `reroute.move: unknown reroute '${rerouteId}'`)]
      if (!isVec2(pos)) return [err('params.invalid', `reroute.move: position for '${rerouteId}' must be {x,y}`)]
      const existing = tx.current.view.graphs[graphId]?.reroutes?.[rerouteId]
      if (existing) {
        tx.set(['view', 'graphs', graphId, 'reroutes', rerouteId, 'position'], { x: pos.x, y: pos.y })
      } else {
        tx.set(['view', 'graphs', graphId, 'reroutes', rerouteId], { position: { x: pos.x, y: pos.y } })
      }
    }
    return []
  },
}

// ---------------------------------------------------------------------------
// reroute.remove {graphId, rerouteIds[], reconnect? = true}
//
// Dissolve reroutes. With reconnect, every surviving consumer of a removed
// reroute is re-linked straight to the chain's surviving source (contracting
// the removed span), so deleting a junction never silently unwires the graph.
// With reconnect: false it behaves like graph.deleteItems.
// ---------------------------------------------------------------------------

const rerouteRemove: CommandDefinition = {
  id: 'reroute.remove',
  run(doc, params, tx) {
    if (!isObj(params) || !Array.isArray(params.rerouteIds))
      return [err('params.invalid', 'reroute.remove: params must be {graphId, rerouteIds[], reconnect?}')]
    const def = graphOf(doc, params.graphId)
    if (!def) return [err('graph.missing', `reroute.remove: unknown graph '${String(params.graphId)}'`)]
    const graphId = params.graphId as string
    const ids = params.rerouteIds.filter((r): r is string => typeof r === 'string')
    const missing = ids.filter((id) => !def.reroutes[id])
    if (missing.length > 0)
      return [err('reroute.missing', `reroute.remove: unknown reroute(s) ${missing.join(', ')}`)]
    if (Object.values(doc.occurrenceTopologies ?? {}).some((topology) => topology.bodyGraph === graphId &&
        Object.values(topology.links).some((link) => link.to.kind === 'body' && isRerouteRef(link.to.endpoint) && ids.includes(link.to.endpoint.reroute))))
      return [err('occurrence.topology.definitionReferenced', 'reroute.remove: an occurrence-local link references a selected reroute')]
    const reconnect = params.reconnect !== false
    const removed = new Set(ids)
    const inRemoved = (e: LinkEndpoint): boolean => isRerouteRef(e) && removed.has(e.reroute)
    const rerouteIndex = buildRerouteIndex(def)

    // Trace upstream from a removed reroute to the first surviving endpoint.
    const survivingSource = (rerouteId: string): LinkEndpoint | undefined => {
      let current = rerouteId
      const visited = new Set<string>()
      for (;;) {
        if (visited.has(current)) return undefined // cycle inside removed set
        visited.add(current)
        const driver = rerouteDriverOf(def, current, rerouteIndex)
        if (!driver) return undefined // undriven chain
        if (!inRemoved(driver.from)) return driver.from
        current = (driver.from as { reroute: string }).reroute
      }
    }

    for (const [key, topology] of Object.entries(doc.occurrenceTopologies ?? {})) {
      if (topology.bodyGraph !== graphId) continue
      for (const link of Object.values(topology.links)) {
        if (link.from.kind !== 'body' || !isRerouteRef(link.from.endpoint) || !removed.has(link.from.endpoint.reroute)) continue
        const source = reconnect ? survivingSource(link.from.endpoint.reroute) : undefined
        if (source === undefined) tx.remove(['occurrenceTopologies', key, 'links', link.id])
        else tx.set(['occurrenceTopologies', key, 'links', link.id, 'from'], { kind: 'body', endpoint: source } as unknown as Json)
      }
    }

    if (reconnect && def.boundary !== undefined) {
      const survivingTargets = (id: string, visited = new Set<string>()): LinkEndpoint[] => {
        if (visited.has(id)) return []
        const next = new Set([...visited, id])
        return (rerouteIndex.successorsOf.get(id) ?? []).flatMap((link) =>
          inRemoved(link.to) ? survivingTargets((link.to as { reroute: string }).reroute, next) : [link.to])
      }
      const replace = (binding: BoundaryBinding, side: 'inputs' | 'outputs'): BoundaryBinding[] => {
        if (binding.viaReroute === undefined || !removed.has(binding.viaReroute)) return [binding]
        const { viaReroute, ...direct } = binding
        const ends = side === 'inputs' ? survivingTargets(viaReroute) : [survivingSource(viaReroute)].filter((end) => end !== undefined)
        if (ends.length === 0 && side === 'outputs' && binding.kind === 'unbound') {
          const input = rerouteBoundaryInput(def, viaReroute)
          if (input !== undefined) return [{ kind: 'unbound', type: binding.type, fromInput: input.id }]
        }
        return ends.length === 0 ? [direct] : ends.map((end): BoundaryBinding => isRerouteRef(end)
          ? { ...direct, viaReroute: end.reroute }
          : isWidgetTapRef(end) ? { kind: 'widgetTap', node: end.node, tap: end.tap }
            : { kind: 'port', node: end.node, port: end.port })
      }
      tx.set(['graphs', graphId, 'boundary'], mapBoundaryItems(def.boundary, (item, side) => {
        const bindings = [item.binds, ...(item.alsoBinds ?? [])].flatMap((binding) => replace(binding, side))
        const { alsoBinds: _also, ...single } = item
        return { ...single, binds: bindings[0]!, ...(bindings.length > 1 ? { alsoBinds: bindings.slice(1) } : {}) }
      }) as unknown as Json)
    }

    const alloc = graphAllocator(tx, graphId, def)
    for (const [linkId, link] of Object.entries(def.links)) {
      const fromRemoved = inRemoved(link.from)
      const toRemoved = inRemoved(link.to)
      if (!fromRemoved && !toRemoved) continue
      removeDefinitionLink(graphId, linkId, tx)
      if (reconnect && fromRemoved && !toRemoved) {
        const source = survivingSource((link.from as { reroute: string }).reroute)
        if (source) {
          const newId = alloc.mint('l')
          tx.set(['graphs', graphId, 'links', newId], {
            id: newId,
            from: source,
            to: link.to,
            ...(link.ext ? { ext: link.ext } : {}),
          } as unknown as Json)
        }
      }
    }
    alloc.commit()
    for (const id of ids) {
      tx.remove(['graphs', graphId, 'reroutes', id])
      if (doc.view.graphs[graphId]?.reroutes?.[id]) {
        tx.remove(['view', 'graphs', graphId, 'reroutes', id])
      }
    }
    return []
  },
}

// ---------------------------------------------------------------------------
// Registry
// ---------------------------------------------------------------------------

export const CORE_COMMANDS: readonly CommandDefinition[] = [
  nodeAdd,
  applyModelProfile,
  regionSetRepeat,
  regionSetCarriedPair,
  regionSetPortRole,
  regionSetOutputRole,
  regionSetBinding,
  nodeRemove,
  graphDeleteItems,
  nodeMove,
  selectionMove,
  nodeSetValueOf(),
  occurrenceSetListCountOf(),
  imageApplyAssetOf(),
  ...registeredExtensionCommands(),
  textSplice,
  nodeSetControllerOf(),
  nodeSetNumberChain,
  nodeSetValuesOf(),
  nodeSetMode,
  nodeSetPreviews,
  nodeSetGeneratePolicy,
  nodeSetTitle,
  workflowSetPreviews,
  workflowSetImageStorageFloat16,
  linkConnect,
  linkRewire,
  linkRewireSource,
  linkDisconnect,
  rerouteAdd,
  rerouteInsert,
  rerouteMove,
  rerouteRemove,
  netCreate,
  netConnectInput,
  netSetSource,
  netRename,
  netRemove,
  netResetView,
  netDisconnectInput,
  viewMoveBoundaryNode,
  viewSetNetCollapsed,
  viewSetNetDisplay,
  viewSetAllNetsDisplay,
  viewSetSubgraphFrame,
  viewSetNodeCollapsed,
  viewSetNodeSize,
  viewInitializePreviewSize,
  viewSetNodeColor,
  viewSetNodeVideo,
  viewSetWidgetRepresentation,
  viewAnswerListCountEstimate,
  viewSetTextBoxLines,
  viewSetPreviewFolded,
  viewSetSectionCollapsed,
  viewSetLineFolded,
  viewSetEditorUnfolded,
  viewSetHistogramVisible,
  viewSetPictureHeight,
  viewCreateGroup,
  viewMoveGroup,
  viewSetGroupBounds,
  viewToggleGroupFold,
  viewSetGroupTitle,
  viewSetGroupColor,
  viewRemoveGroup,
  viewSetBookmark,
  viewClearBookmark,
  ...DYNAMIC_COMMANDS,
  ...MEMBER_COMMANDS,
  ...BOUNDARY_COMMANDS,
  ...SUBGRAPH_COMMANDS,
  ...REPLACE_COMMANDS,
  ...JOIN_COMMANDS,
  importCompletionCommand(),
  ...CLIPBOARD_COMMANDS,
  ...EXPOSED_COMMANDS,
  ...EXPOSED_PREVIEW_COMMANDS,
  ...APP_LAYOUT_COMMANDS,
  ...OCCURRENCE_LINK_COMMANDS,
]

// ---------------------------------------------------------------------------
// batch {invocations: [{command, params}...]}
//
// Runs sub-commands sequentially against ONE transaction, so a compound
// gesture (materialize a dynamic ghost + connect the link that caused it)
// commits atomically: one revision, one undo step, all-or-nothing when any
// sub-command errors or the invariant checker rejects the result. Plain
// data like every invocation - serializable across IPC and sync logs.
// Nested batches are rejected: composition happens at ONE level so a batch
// in a log is always a flat, bounded list of primitive commands.
// ---------------------------------------------------------------------------

function batchCommand(registry: ReadonlyMap<string, CommandDefinition>, navigation = false): CommandDefinition {
  return {
    id: navigation ? 'view.navigate' : 'batch',
    ...(navigation ? { history: 'omit' as const } : {}),
    prepareForSharedReplay(doc, params, context, actor) {
      if (!isObj(params) || !Array.isArray(params.invocations)) return undefined
      const tx = createTransactionBuilder(doc, actor)
      const invocations: Json[] = []
      // An inner command runs here only so that a later one's preparation sees its writes; the batch itself runs at dispatch.
      const lastPrepared = params.invocations.reduce<number>((last, invocation, index) => isObj(invocation) &&
        typeof invocation.command === 'string' && registry.get(invocation.command)?.prepareForSharedReplay !== undefined ? index : last, -1)
      for (const [index, invocation] of params.invocations.entries()) {
        if (!isObj(invocation) || typeof invocation.command !== 'string') {
          return {
            ok: false,
            diagnostics: [err('params.invalid', 'batch: each invocation must be {command, params}')],
          }
        }
        if (invocation.command === 'batch' || invocation.command === 'view.navigate') {
          return {
            ok: false,
            diagnostics: [err('batch.nested', 'batch: nested batches are not allowed')],
          }
        }
        if (navigation && !['view.setSubgraphFrame', 'node.move', 'view.moveBoundaryNode'].includes(invocation.command))
          return { ok: false, diagnostics: [err('params.invalid', 'view.navigate: expected frame navigation geometry')] }
        const definition = registry.get(invocation.command)
        if (definition === undefined) {
          return {
            ok: false,
            diagnostics: [err('command.unknown', `batch: unknown command '${invocation.command}'`)],
          }
        }
        const prepared = definition.prepareForSharedReplay?.(
          tx.current,
          invocation.params as Json,
          context,
          actor,
        )
        if (prepared !== undefined && !prepared.ok) return prepared
        const effective = prepared === undefined ? invocation : { ...invocation, params: prepared.params }
        invocations.push(effective)
        if (index >= lastPrepared) continue
        const diagnostics = executeCommand(
          definition,
          tx.current,
          effective.params as Json,
          tx,
          context,
        )
        if (diagnostics.some((diagnostic) => diagnostic.severity === 'error')) {
          return { ok: false, diagnostics }
        }
      }
      return { ok: true, params: { ...params, invocations } }
    },
    run(_doc, params, tx, context) {
      if (!isObj(params) || !Array.isArray(params.invocations) || params.invocations.length === 0)
        return [err('params.invalid', 'batch: params must be {invocations: [{command, params}, ...]}')]
      const collected: Diagnostic[] = []
      for (const inv of params.invocations) {
        if (!isObj(inv) || typeof inv.command !== 'string')
          return [err('params.invalid', 'batch: each invocation must be {command, params}')]
        if (inv.command === 'batch' || inv.command === 'view.navigate') return [err('batch.nested', 'batch: nested batches are not allowed')]
        if (navigation && !['view.setSubgraphFrame', 'node.move', 'view.moveBoundaryNode'].includes(inv.command))
          return [err('params.invalid', 'view.navigate: expected frame navigation geometry')]
        const def = registry.get(inv.command)
        if (!def) return [err('command.unknown', `batch: unknown command '${inv.command}'`)]
        // Later sub-commands must see earlier writes: run against the
        // transaction's working copy, not the pre-batch document.
        const diags = executeCommand(def, tx.current, inv.params as Json, tx, context)
        collected.push(...diags)
        // Any error aborts the whole batch (dispatch rejects; nothing applies).
        if (diags.some((d) => d.severity === 'error')) return collected
      }
      return collected
    },
  }
}

export function coreCommandRegistry(
  extra: readonly CommandDefinition[] = [],
  resolve?: SchemaResolver,
): ReadonlyMap<string, CommandDefinition> {
  const map = new Map<string, CommandDefinition>()
  for (const cmd of [
    ...CORE_COMMANDS.filter((candidate) =>
      candidate.id !== 'node.setController' &&
      candidate.id !== 'node.setValue' &&
      candidate.id !== 'node.setValues' &&
      candidate.id !== 'occurrence.setListCount' &&
      candidate.id !== 'image.applyAsset' &&
      candidate.id !== 'image.compositorApply'),
    nodeSetControllerOf(resolve),
    nodeSetValueOf(resolve),
    nodeSetValuesOf(resolve),
    occurrenceSetListCountOf(resolve),
    imageApplyAssetOf(resolve),
    ...registeredExtensionCommands(resolve),
    ...extra,
  ]) {
    if (map.has(cmd.id)) throw new Error(`duplicate command id '${cmd.id}'`)
    map.set(cmd.id, cmd)
  }
  map.set('batch', batchCommand(map))
  map.set('view.navigate', batchCommand(map, true))
  return map
}
