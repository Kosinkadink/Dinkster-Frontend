/**
 * Framework-free context-menu helpers: the anchor shape the host constructs
 * at open time, the flat item list keyboard navigation walks, and the
 * canvas-hit -> menu-target mapping that MenuRegistry items are resolved
 * against. The shared ProductCascadingMenu receives the resolved entries;
 * registry lookup and availability remain owned by the app.
 */

import { sceneNodeTarget, type Hit, type OccurrenceMutationPlanner, type Scene } from '@dinkster/canvas'
import { t } from '@dinkster/core'
import { boundaryItems, catalogTypesCompatible, constructsOf, coreCommandRegistry, createTransactionBuilder, deriveBoundarySchema, effectiveOccurrenceTopology, elabInputsOf, elabOutputsOf, elaborateInterface, executeCommand, isPortEndpoint, occurrenceDynamicView, subgraphDefIdOf, typesCompatible, widgetRepresentationsOf, type BoundaryBinding, type CommandInvocation, type Json, type LinkEndpoint, type MenuContext, type MenuItem, type MenuRegistry, type MenuTarget, type NodeSchema, type ResolvedMenuGroup, type SchemaResolver, type WidgetLooks, type WidgetSpec, type WorkflowDocument } from '@dinkster/core'

/** Where and on what the menu opened; anchored in canvas-pane CSS px. */
export interface MenuAnchor {
  readonly x: number
  readonly y: number
  readonly worldX: number
  readonly worldY: number
  readonly groups: readonly ResolvedMenuGroup[]
}

/** Direct removal takes the member's wires with it; pack steps deliberately do not. */
export function memberRemovalInvocation(
  doc: WorkflowDocument,
  schema: NodeSchema,
  graphId: string,
  nodeId: string,
  construct: string,
  member: string,
): CommandInvocation | undefined {
  const graph = doc.graphs[graphId]
  if (graph === undefined) return undefined
  const node = graph.nodes[nodeId]
  if (node === undefined) return undefined
  const spec = constructsOf(schema, node.dynamic).get(construct)
  const members = node.dynamic?.[construct]?.members ?? []
  if (spec?.kind !== 'group' || typeof spec.grows !== 'string' || !members.includes(member) || members.length <= spec.minMembers) return undefined
  const prefix = `${construct}.${member}`
  const touches = (end: LinkEndpoint | BoundaryBinding): boolean => {
    if (!('node' in end) || end.node !== nodeId) return false
    const port = 'tap' in end ? end.tap : 'port' in end ? end.port : undefined
    return typeof port === 'string' && (port === prefix || port.startsWith(`${prefix}.`))
  }
  const invocations: CommandInvocation[] = []
  for (const [linkId, link] of Object.entries(graph.links)) {
    if (touches(link.from) || touches(link.to)) invocations.push({ command: 'link.disconnect', params: { graphId, linkId } })
  }
  for (const [netId, net] of Object.entries(graph.nets)) {
    if (touches(net.source)) invocations.push({ command: 'net.remove', params: { graphId, netId } })
    else for (const sink of net.sinks) {
      if (touches(sink)) invocations.push({ command: 'net.disconnectInput', params: { graphId, to: { ...sink } } })
    }
  }
  for (const side of ['inputs', 'outputs'] as const) {
    for (const item of boundaryItems(graph.boundary, side)) {
      for (const binding of [item.binds, ...(item.alsoBinds ?? [])]) {
        if (touches(binding)) invocations.push({ command: 'boundary.unbind', params: { graphId, side, itemId: item.id, ...binding } })
      }
    }
  }
  invocations.push({ command: 'dynamic.removeMember', params: { graphId, nodeId, construct, member } })
  return { command: 'batch', params: { invocations } as unknown as Json }
}

/** Flat item list (for keyboard nav); sep marks the first item of a later group. */
export function menuFlat(groups: readonly ResolvedMenuGroup[]): { item: MenuItem; sep: boolean }[] {
  const out: { item: MenuItem; sep: boolean }[] = []
  groups.forEach((group) => {
    const items = group.items.flatMap((item): MenuItem[] => {
      if (item.disabled === true && item.keepWhenDisabled !== true) return []
      if (item.children === undefined) return [item]
      const children = menuFlat([{ group: group.group, items: item.children }]).map((entry) => entry.item)
      return children.length === 0 ? [] : [{ ...item, children }]
    })
    const separated = out.length > 0
    items.forEach((item, index) => out.push({ item, sep: separated && index === 0 }))
  })
  return out
}

/** A selected frame covers descendants, including through nested frames. */
export function selectionSurfaces(
  scene: Scene,
  selection: { readonly nodes: ReadonlySet<string>; readonly reroutes: ReadonlySet<string>; readonly groups: ReadonlySet<string> },
) {
  const nodes = new Map(scene.nodes.map((node) => [node.id, node]))
  const covered = (frameId: string | undefined): boolean => {
    while (frameId !== undefined) {
      if (selection.nodes.has(frameId)) return true
      frameId = nodes.get(frameId)?.source?.frameId
    }
    return false
  }
  const selected = scene.nodes.filter((node) => selection.nodes.has(node.id) && !covered(node.source?.frameId))
  const reroutes = scene.reroutes.filter((point) => selection.reroutes.has(point.id) && !covered(point.source?.frameId))
  const groups = scene.groups.filter((group) => selection.groups.has(group.id) && !covered(group.source?.frameId))
  const surfaces = new Set([
    ...selected,
    ...reroutes,
    ...groups,
  ].map((item) => item.source?.frameId))
  return [...surfaces].map((frameId) => ({
    nodes: selected.filter((node) => node.source?.frameId === frameId),
    reroutes: reroutes.filter((point) => point.source?.frameId === frameId),
    groups: groups.filter((group) => group.source?.frameId === frameId),
  }))
}

export function selectionOnSurface(
  scene: Scene,
  selection: { readonly nodes: ReadonlySet<string>; readonly reroutes: ReadonlySet<string>; readonly groups: ReadonlySet<string> },
) {
  const surfaces = selectionSurfaces(scene, selection)
  return surfaces.length === 1 ? surfaces[0] : undefined
}

/** Group bounds belong to one drawn surface, not merely one graph definition. */
export function selectionGroupInvocation(
  scene: Scene,
  selection: { readonly nodes: ReadonlySet<string>; readonly reroutes: ReadonlySet<string>; readonly groups: ReadonlySet<string> },
): CommandInvocation | undefined {
  const selected = selectionOnSurface(scene, selection)?.nodes
  if (selected === undefined || selected.length === 0) return undefined
  const source = selected[0]!.source
  const minX = Math.min(...selected.map((node) => node.x)) - (source?.offsetX ?? 0)
  const minY = Math.min(...selected.map((node) => node.y)) - (source?.offsetY ?? 0)
  const maxX = Math.max(...selected.map((node) => node.x + node.layout.width)) - (source?.offsetX ?? 0)
  const maxY = Math.max(...selected.map((node) => node.y + node.layout.height)) - (source?.offsetY ?? 0)
  const pad = 20
  const headroom = 30
  return {
    command: 'view.createGroup',
    params: {
      graphId: sceneNodeTarget(scene, selected[0]!).graphId,
      title: 'Group',
      bounds: {
        x: Math.round(minX - pad), y: Math.round(minY - pad - headroom),
        width: Math.round(maxX - minX + pad * 2), height: Math.round(maxY - minY + pad * 2 + headroom),
      },
    },
  }
}

/** Resolve a canvas menu, including app-owned availability overrides. */
export function resolveNodeMenuGroups(
  registry: MenuRegistry,
  ctx: MenuContext,
  queueUpToAvailable: boolean,
  createSubgraphAvailable = true,
  queueUpToReason?: string,
  groupSelectionAvailable = true,
): readonly ResolvedMenuGroup[] {
  return registry.resolve(ctx).map((group) => ({
    ...group,
    items: group.items.filter((item) => item.id !== 'core.node.groupSelection' || groupSelectionAvailable).map((item) =>
      item.id === 'core.node.queueSelection' && !queueUpToAvailable
        ? { ...item, disabled: true, ...(queueUpToReason === undefined ? {} : { disabledReason: queueUpToReason }) }
        : item.id === 'core.canvas.createSubgraph' && !createSubgraphAvailable
          ? { ...item, disabled: true }
          : item),
  }))
}

/** Lifecycle actions belong only to selection-level construct menus. */
export function selectionLifecycleMenuGroups(
  target: MenuTarget,
  group: ResolvedMenuGroup,
): readonly ResolvedMenuGroup[] {
  switch (target.kind) {
    case 'node':
    case 'group':
    case 'reroute':
      return [group]
    default:
      return []
  }
}

/** Offer enclosing definitions only along the navigation's exact occurrence path. */
export function ancestorPromotionMenuGroup(
  groups: readonly ResolvedMenuGroup[],
  doc: WorkflowDocument,
  graphStack: readonly string[],
  instancePath: readonly string[] | undefined,
  disabled: boolean,
  target?: MenuTarget,
): ResolvedMenuGroup | undefined {
  if (instancePath === undefined || instancePath.length !== graphStack.length - 1 || graphStack.length < 3) return undefined
  const candidates = groups.flatMap((group) => group.items).filter((item) =>
    item.id === 'core.widget.subgraphNode.show' || item.id === 'core.widget.subgraphNode.remove' ||
    item.id.startsWith('core.boundary.showWhole.') || item.id.startsWith('core.boundary.hideWhole.'))
  const graphId = graphStack.at(-1)!
  if (target?.kind === 'widget' && target.synthetic !== true && target.address !== undefined &&
      !candidates.some((item) => item.id.startsWith('core.widget.subgraphNode.')) &&
      boundaryItems(doc.graphs[graphId]?.boundary, 'inputs').some((item) => item.promoted === true &&
        [item.binds, ...(item.alsoBinds ?? [])].some((binding) => binding.kind === 'port' && binding.node === target.nodeId && binding.port === target.address!.port))) {
    candidates.push({ id: 'core.widget.subgraphNode.show', label: t('canvas.menu.showOnSubgraphNode'), action: {
      kind: 'command', invocation: { command: 'boundary.showOnSubgraphNode', params: { graphId, node: target.nodeId, port: target.address.port } },
    } })
  }
  const items = candidates.flatMap((item) => {
    const action = item.action
    if (action?.kind !== 'command') return []
    const params = action.invocation.params
    if (params === null || typeof params !== 'object' || Array.isArray(params)) return []
    const { graphId, node, port } = params as { readonly [key: string]: Json }
    if (typeof graphId !== 'string' || typeof node !== 'string' || typeof port !== 'string') return []
    return [{ id: `ancestor.${item.id}`, label: item.label.replace(/^Remove (.+) from subgraph node$/, 'Show $1 on enclosing subgraph')
      .replace('Remove from subgraph node', 'Show on enclosing subgraph').replace('on subgraph node', 'on enclosing subgraph'),
    disabled: disabled || item.disabled === true,
    children: graphStack.slice(1, -1).map((ancestor, index) => ({
      id: `ancestor.${item.id}.${index}`, label: `Show on ${doc.graphs[ancestor]?.name || ancestor}`,
      action: { kind: 'host' as const, action: 'showOnAncestor', params: {
        graphId, node, port,
        ancestors: graphStack.slice(index + 1, -1).map((parent, offset) => ({
          graphId: parent, node: instancePath[index + 1 + offset]!,
        })).reverse(),
      } },
    })).reverse() }]
  })
  return items.length === 0 ? undefined : { group: '86-ancestor-promotion', items }
}

/**
 * Context-menu switcher for a schema-authorized representation set. The command
 * writes view state only; the schema/default/value/socket remain untouched.
 */
export function widgetRepresentationMenuGroup(input: {
  readonly graphId: string
  readonly nodeId: string
  readonly inputId: string
  readonly spec: WidgetSpec
  readonly looks: WidgetLooks
  readonly selected?: string
  readonly disabled?: boolean
}): ResolvedMenuGroup | undefined {
  const set = widgetRepresentationsOf(input.spec, input.looks)
  if (set === undefined || !set.userSwitchable || set.representations.length < 2) return undefined
  return {
    group: '45-widget-representation',
    items: [{
      id: 'core.widget.representation',
      label: t('canvas.menu.display'),
      ...(input.disabled === undefined ? {} : { disabled: input.disabled }),
      children: set.representations.map((representation) => ({
        id: `core.widget.representation.${representation.id}`,
        label: representation.displayName || representation.id,
        checked: input.selected === representation.id,
        ...(input.disabled === undefined ? {} : { disabled: input.disabled }),
        action: {
          kind: 'command' as const,
          invocation: {
            command: 'view.setWidgetRepresentation',
            params: {
              graphId: input.graphId,
              nodeId: input.nodeId,
              inputId: input.inputId,
              representation: representation.id,
            },
          },
        },
      })),
    }],
  }
}

/**
 * Document address for representation view state. Dynamic widgets key view
 * state by their elaborated value key. A locked inner row keeps its own
 * display choice even when an outside input owns its value.
 */
export function widgetRepresentationAddress(
  hit: Extract<Hit, { kind: 'widget' }>,
  graphId: string,
): { readonly graphId: string; readonly nodeId: string; readonly inputId: string } {
  const owner = hit.row.boundaryOwned === true ? undefined : hit.row.familyOwner
  return {
    graphId: owner?.graphId ?? graphId,
    nodeId: owner?.nodeId ?? hit.node.id,
    inputId: owner?.valueKey ?? hit.row.valueKey,
  }
}

/** Pair choices use the body-facing types, not collected outer list types. */
export function carriedPairMenuGroup(input: {
  readonly document: WorkflowDocument
  readonly scene: Scene
  readonly graphId: string
  readonly nodeId: string
  readonly instancePath: readonly string[]
  readonly side: 'in' | 'out'
  readonly port: string
  readonly resolve: SchemaResolver
  readonly disabled: boolean
}): ResolvedMenuGroup | undefined {
  const node = input.document.graphs[input.graphId]?.nodes[input.nodeId]
  const region = node?.region
  if (node === undefined || region === undefined) return undefined
  const bodyId = subgraphDefIdOf(node.type)
  const body = bodyId === undefined ? undefined : input.document.graphs[bodyId]
  if (body === undefined || input.side === 'in' &&
      (region.elementPorts?.includes(input.port) || region.countPort === input.port)) return undefined
  const schema = deriveBoundarySchema(body, input.resolve).schema
  if (schema === undefined) return undefined
  const elab = elaborateInterface(schema, node)
  const connected = occurrenceDynamicView(input.document, input.resolve, input.instancePath).inputPorts.get(node.id) ?? []
  const wireless = new Set(boundaryItems(body.boundary, 'inputs')
    .filter((item) => item.wireHidden === true && !connected.includes(item.id)).map((item) => item.id))
  const existing = input.side === 'in'
    ? Object.entries(region.outputRoles ?? {}).find(([, role]) => role.kind === 'state' && role.statePort === input.port)
    : Object.entries(region.outputRoles ?? {}).find(([id, role]) => id === input.port && role.kind === 'state')
  const partner = existing?.[1].kind === 'state' ? input.side === 'in' ? existing[0] : existing[1].statePort : undefined
  const inputs = elabInputsOf(elab).map((pin) => pin.spec)
    .filter((pin) => !region.elementPorts?.includes(pin.id) && pin.id !== region.countPort &&
      (!wireless.has(pin.id) || input.side === 'out' && pin.id === partner))
  const outputs = elabOutputsOf(elab).map((pin) => pin.spec).filter((pin) => pin.id !== region.untilOutput)
  const action = (inputId: string, outputId: string, carried: boolean) => ({ kind: 'command' as const, invocation: {
    command: 'region.setCarriedPair', params: { graphId: input.graphId, nodeId: input.nodeId, inputId, outputId, carried },
  } })
  const unpair = existing?.[1].kind === 'state' ? {
    id: 'core.repeat.carry', label: t('canvas.menu.carryToNextRound'), checked: true, disabled: input.disabled,
    action: action(existing[1].statePort, existing[0], false),
  } : undefined
  const target = (input.side === 'in' ? inputs : outputs).find((pin) => pin.id === input.port)
  if (target === undefined) return unpair === undefined ? undefined : { group: '41-repeat-carry', items: [unpair] }
  const candidates = (input.side === 'in' ? outputs : inputs).filter((pin) => {
    if (pin.id === partner) return true
    const from = input.side === 'in' ? pin.type : target.type
    const to = input.side === 'in' ? target.type : pin.type
    return (input.scene.typeAcceptance === undefined ? undefined : catalogTypesCompatible(from, to, input.scene.typeAcceptance))
      ?? typesCompatible(from, to)
  }).map((pin): MenuItem => ({
    id: `core.repeat.carry.${pin.id}`, label: pin.displayName ?? pin.id, disabled: input.disabled,
    checked: pin.id === partner,
    action: action(input.side === 'in' ? input.port : pin.id, input.side === 'out' ? input.port : pin.id, pin.id !== partner),
  }))
  if (unpair !== undefined && (candidates.length <= 1 || !candidates.some((pin) => pin.checked)))
    return { group: '41-repeat-carry', items: [unpair] }
  if (candidates.length === 0) return undefined
  return { group: '41-repeat-carry', items: [{ id: 'core.repeat.carry', label: t('canvas.menu.carryToNextRound'), disabled: input.disabled,
    ...(candidates.length === 1 ? { action: candidates[0]!.action! } : { children: candidates }),
  }] }
}

/** Until disconnects only the entered occurrence, never its shared body. */
export function regionControlMenuGroup(input: {
  readonly document: WorkflowDocument
  readonly scene: Scene
  readonly hit: Extract<Hit, { kind: 'boundary-pin' }>
  readonly resolve: SchemaResolver
  readonly planner: OccurrenceMutationPlanner | undefined
  readonly disabled: boolean
}): ResolvedMenuGroup | undefined {
  const { scene, hit } = input
  if (!hit.regionUntil || scene.occurrence === undefined) return undefined
  const link = scene.links.find((link) => link.to.kind === 'boundary' && link.to.item === hit.item && link.effectiveIdentity !== undefined)
  if (link?.effectiveIdentity === undefined) return undefined
  const planned = input.planner?.planOccurrenceLinkMutation(input.document, input.resolve, {
    kind: 'disconnect', ...scene.occurrence, link: link.effectiveIdentity,
  })
  if (planned === undefined || !planned.ok) return undefined
  return { group: '30-region-control', items: [{
    id: 'core.region.until.disconnect', label: t('canvas.menu.disconnect'), disabled: input.disabled,
    action: { kind: 'command', invocation: planned.invocation },
  }] }
}

/** A curve owns its histogram visibility, independently of its value's owner. */
export function curveHistogramMenuGroup(input: {
  readonly document: WorkflowDocument
  readonly scene: Scene
  readonly hit: Pick<Extract<Hit, { kind: 'widget' }>, 'node' | 'row' | 'bnode'>
  readonly resolve: SchemaResolver
  readonly planner?: OccurrenceMutationPlanner
  readonly disabled: boolean
}): ResolvedMenuGroup | undefined {
  const { document, scene, hit } = input
  const histogram = hit.row.histogram
  if (hit.bnode !== undefined || histogram === undefined) return undefined
  const graphId = scene.graphId
  const nodeId = hit.node.id
  const valueKey = hit.row.valueKey
  const shown = histogram.connected ||
    (document.view.graphs[graphId]?.nodes[nodeId]?.histogramVisibility?.[valueKey] ?? hit.row.spec.options['histogramVisible']) !== false
  const invocations: CommandInvocation[] = []
  let disabledReason: string | undefined
  if (shown && histogram.connected) {
    if (scene.occurrence !== undefined) {
      const effective = effectiveOccurrenceTopology(document, input.resolve, scene.occurrence.owner)
      const links = [...effective.links, ...effective.projectedParentLinks].filter((link) =>
        link.to.graphId === graphId && isPortEndpoint(link.to.endpoint) && link.to.endpoint.node === nodeId && link.to.endpoint.port === histogram.portId)
      // Each trusted plan fingerprints the document after earlier removals.
      // Nothing is published until the complete batch is dispatched.
      const tx = createTransactionBuilder(document)
      const registry = coreCommandRegistry([], input.resolve)
      disabledReason = effective.diagnostics.find((diagnostic) => diagnostic.severity === 'error')?.message
      if (links.length === 0) disabledReason ??= 'The histogram connection cannot be resolved.'
      for (const link of links) {
        if (disabledReason !== undefined) break
        const planned = input.planner?.planOccurrenceLinkMutation(tx.current, input.resolve, {
          kind: 'disconnect', ...scene.occurrence, link: link.identity,
        })
        if (planned === undefined || !planned.ok) {
          disabledReason = planned === undefined ? 'Occurrence-local link editing is unavailable.' : planned.diagnostics[0]?.message ?? 'The histogram connection cannot be resolved.'
          break
        }
        const diagnostics = executeCommand(registry.get(planned.invocation.command)!, tx.current, planned.invocation.params, tx, { kind: 'initial' })
        disabledReason = diagnostics.find((diagnostic) => diagnostic.severity === 'error')?.message
        invocations.push(planned.invocation)
      }
    } else {
      const graph = document.graphs[graphId]!
      const targetsHistogram = (end: { readonly node: string; readonly port: string }) => end.node === nodeId && end.port === histogram.portId
      for (const link of Object.values(graph.links)) {
        if (isPortEndpoint(link.to) && targetsHistogram(link.to)) invocations.push({ command: 'link.disconnect', params: { graphId, linkId: link.id } })
      }
      if (Object.values(graph.nets).some((net) => net.sinks.some(targetsHistogram))) {
        invocations.push({ command: 'net.disconnectInput', params: { graphId, to: { node: nodeId, port: histogram.portId } } })
      }
      for (const item of boundaryItems(graph.boundary, 'inputs')) {
        if ([item.binds, ...(item.alsoBinds ?? [])].some((binding) => binding.kind === 'port' && targetsHistogram(binding))) {
          invocations.push({ command: 'boundary.unbind', params: { graphId, side: 'inputs', itemId: item.id, node: nodeId, port: histogram.portId } })
        }
      }
      if (invocations.length === 0) disabledReason = 'The histogram connection cannot be resolved.'
    }
  }
  invocations.push({ command: 'view.setHistogramVisible', params: { graphId, nodeId, valueKey, visible: !shown } })
  return {
    group: '45-curve-histogram',
    items: [{
      id: 'core.widget.histogramVisibility', label: t(shown ? 'canvas.menu.hideHistogramInput' : 'canvas.menu.showHistogramInput'),
      disabled: input.disabled || disabledReason !== undefined,
      ...(disabledReason === undefined ? {} : { disabledReason }),
      action: { kind: 'command', invocation: invocations.length === 1 ? invocations[0]! : { command: 'batch', params: { invocations: invocations as unknown as Json } } },
    }],
  }
}

/**
 * Live-preview capability callback for menu gating, or undefined when the
 * schema resolver is unavailable. Current backends declare `emitsPreviews`
 * on capable node types and skip preview work for the rest.
 */
export function previewCapabilityOf(
  resolve: ((nodeType: string) => { readonly emitsPreviews?: boolean } | undefined) | undefined,
): ((nodeType: string) => boolean) | undefined {
  if (resolve === undefined) return undefined
  return (nodeType) => resolve(nodeType)?.emitsPreviews === true
}

/** Build the one menu context consumed by both canvas right-click and More. */
export function canvasMenuContext(input: {
  readonly doc: WorkflowDocument
  readonly namedNets: boolean
  readonly graphId: string
  readonly target: MenuTarget
  readonly selection: MenuContext['selection']
  readonly worldX: number
  readonly worldY: number
  /** Schema display name of the target node; lets items detect real renames. */
  readonly nodeDisplayName?: string
  /** Full help availability for the target node. */
  readonly nodeHasDocs?: boolean
  /** Live-preview capability by node type; omitted = unknown (menu everywhere). */
  readonly previewCapable?: (nodeType: string) => boolean
  /** Node schemas by type, for items that read a node's rows. */
  readonly resolve?: (nodeType: string) => NodeSchema | undefined
  readonly retainedOutputNodeIds?: readonly string[]
  readonly shortcuts?: Readonly<Record<string, string>>
}): MenuContext {
  return {
    doc: input.doc,
    features: { namedNets: input.namedNets },
    ...(input.nodeDisplayName !== undefined ? { nodeDisplayName: input.nodeDisplayName } : {}),
    ...(input.nodeHasDocs !== undefined ? { nodeHasDocs: input.nodeHasDocs } : {}),
    ...(input.previewCapable !== undefined ? { previewCapable: input.previewCapable } : {}),
    ...(input.resolve !== undefined ? { resolve: input.resolve } : {}),
    ...(input.retainedOutputNodeIds !== undefined ? { retainedOutputNodeIds: input.retainedOutputNodeIds } : {}),
    ...(input.shortcuts !== undefined ? { shortcuts: input.shortcuts } : {}),
    graphId: input.graphId,
    target: input.target,
    selection: input.selection,
    worldX: input.worldX,
    worldY: input.worldY,
  }
}

/** Widget-row menu identity shared by context menus and lens affordances. */
export function widgetMenuTarget(
  nodeId: string,
  row: Extract<Hit, { kind: 'widget' }>['row'],
): MenuTarget {
  const synthetic = row.ghost === true || row.materialize !== undefined
  const owner =
    !synthetic && row.familyOwner !== undefined
      ? {
          owner: {
            graphId: row.familyOwner.graphId,
            nodeId: row.familyOwner.nodeId,
            inputId: row.familyOwner.valueKey,
          },
        }
      : {}
  return {
    kind: 'widget',
    nodeId,
    inputId: row.inputId,
    address: { port: row.address.port },
    ...owner,
    ...(synthetic ? { synthetic: true as const } : {}),
    ...(row.selector !== undefined || row.dynamicSlot !== undefined ? { construct: true as const } : {}),
  }
}

/** Canvas hit -> plain menu target. */
export function menuTargetOf(hit: Hit): MenuTarget {
  if (hit.kind === 'widget' && hit.row.repeatPin !== undefined) {
    return { kind: 'pin', nodeId: hit.node.id, portId: hit.row.repeatPin.port, direction: hit.row.repeatPin.side }
  }
  switch (hit.kind) {
    case 'empty':
      return { kind: 'canvas' }
    case 'link':
      return {
        kind: 'link',
        linkId: hit.link.id,
        ...(hit.link.effectiveIdentity?.kind === 'occurrence' ? { occurrenceOwner: hit.link.effectiveIdentity.owner } : {}),
        ...(hit.link.boundary === true ? { boundary: true as const } : {}),
        ...(hit.link.netId !== undefined ? { netId: hit.link.netId } : {}),
        to:
          hit.link.to.kind === 'port'
            ? {
                node: hit.link.to.node,
                port: hit.link.to.port,
              }
            : hit.link.to.kind === 'reroute'
              ? { reroute: hit.link.to.reroute }
              : // 'boundary' ends are unreachable: boundary noodles are
                // excluded from link hit-testing.
                { reroute: '' },
      }
    case 'reroute':
    // Ghost sockets never reach the context menu (its hitTest does not
    // reveal them), but the junction menu is the right fallback anyway.
    case 'rerouteSocket':
      return { kind: 'reroute', rerouteId: hit.reroute.id,
        ...(hit.reroute.occurrenceOwner === undefined ? {} : { occurrenceOwner: hit.reroute.occurrenceOwner }),
      }
    case 'pin':
      // Structural identity (address), not the elab view key: menu items
      // build command endpoints from this.
      return {
        kind: 'pin',
        nodeId: hit.node.id,
        portId: hit.pin.address.port,
        direction: hit.direction,
      }
    case 'widgetTap':
      return {
        kind: 'widget',
        nodeId: hit.node.id,
        inputId: hit.input,
        // Tap pins carry no owner value key, so unpersisted taps can only
        // be flagged, never redirected.
        ...(hit.pin.ghost === true || hit.pin.materialize !== undefined
          ? { synthetic: true as const }
          : {}),
      }
    case 'widget': {
      // A field on a subgraph's Inputs panel belongs to the panel, which has
      // no menu of its own. Save targets reset their parts together; other
      // editor rows open the node's menu.
      if (hit.bnode !== undefined) return { kind: 'canvas' }
      if (hit.row.viewId === 'core.saveTarget')
        return { kind: 'saveTarget', nodeId: hit.node.id, inputId: hit.row.inputId }
      if (hit.row.editor === true) return { kind: 'node', nodeId: hit.node.id }
      const index = hit.node.layout.rows.indexOf(hit.row)
      const line = hit.node.layout.lines?.find((line) => index >= line.first && index <= line.last)
      return {
        ...widgetMenuTarget(hit.node.id, hit.row),
        ...(line === undefined ? {} : { line: { key: line.key, folded: line.folded } }),
      }
    }
    case 'line':
      return { kind: 'line', nodeId: hit.node.id, key: hit.line.key, folded: hit.line.folded }
    case 'button': {
      const index = hit.node.layout.rows.indexOf(hit.row)
      const line = hit.node.layout.lines?.find((line) => index >= line.first && index <= line.last)
      return line === undefined ? { kind: 'button', nodeId: hit.node.id, buttonId: hit.row.buttonId }
        : { kind: 'line', nodeId: hit.node.id, key: line.key, folded: line.folded }
    }
    case 'growth':
      return { kind: 'growth', nodeId: hit.node.id, construct: hit.row.construct }
    case 'section':
      return {
        kind: 'section',
        nodeId: hit.node.id,
        sectionId: hit.row.sectionId,
        ...(hit.bnode === undefined ? {} : { inputsPanel: true }),
        collapsedByDefault: hit.row.collapsedByDefault === true,
        collapsed: hit.row.collapsed,
      }
    case 'netStub':
      return {
        kind: 'net',
        netId: hit.stub.netId,
        role: hit.stub.role,
        nodeId: hit.stub.nodeId,
        portId: hit.stub.portId,
      }
    case 'group-header':
    case 'group-resize':
      return { kind: 'group', groupId: hit.group.id }
    case 'boundary-pin':
      if (hit.regionIndex || hit.regionUntil) return { kind: 'regionControl', control: hit.regionUntil ? 'until' : 'counter' }
      return { kind: 'canvas' }
    case 'boundary-header':
    case 'boundary-body':
      // Ordinary boundary panels are view affordances without node actions.
      return { kind: 'canvas' }
    default:
      return { kind: 'node', nodeId: hit.node.id }
  }
}
