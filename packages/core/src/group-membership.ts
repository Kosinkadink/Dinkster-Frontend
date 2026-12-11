import type { CommandInvocation } from './commands/contract.js'
import type { GroupMembership, JsonObject, WorkflowDocument } from './format/document.js'

export interface GroupItemGeometry {
  readonly kind: keyof GroupMembership
  readonly id: string
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
}

export type GroupGeometryResolver = (document: WorkflowDocument, graphId: string) => readonly GroupItemGeometry[]

const kinds = ['nodes', 'reroutes', 'groups', 'boundary'] as const
const empty = (): { [K in keyof GroupMembership]: Record<string, string> } => ({ nodes: {}, reroutes: {}, groups: {}, boundary: {} })

/** Transfer only relationships whose item and immediate parent both survive. */
export function remapGroupMembership(
  membership: GroupMembership,
  ids: { readonly [K in keyof GroupMembership]: ReadonlyMap<string, string> },
): GroupMembership {
  const result = empty()
  for (const kind of kinds) {
    for (const [oldId, oldParent] of Object.entries(membership[kind])) {
      const id = ids[kind].get(oldId)
      const parent = ids.groups.get(oldParent)
      if (id !== undefined && parent !== undefined) result[kind][id] = parent
    }
  }
  return result
}

/** Whether an item descends from a group, including nested groups. */
export function belongsToGroup(membership: GroupMembership, kind: keyof GroupMembership, id: string, groupId: string): boolean {
  const seen = new Set<string>()
  let parent = membership[kind][id]
  while (parent !== undefined && !seen.has(parent)) {
    if (parent === groupId) return true
    seen.add(parent)
    parent = membership.groups[parent]
  }
  return false
}

export function containingGroup(item: GroupItemGeometry, geometry: readonly GroupItemGeometry[], membership: GroupMembership): string | undefined {
  return [...geometry].reverse().find((group) => group.kind === 'groups' &&
    !(item.kind === 'groups' && (item.id === group.id || belongsToGroup(membership, 'groups', group.id, item.id))) &&
    item.x >= group.x && item.y >= group.y &&
    item.x + item.width <= group.x + group.width && item.y + item.height <= group.y + group.height)?.id
}

/** Legacy workflows acquire a single full-bounds parent per item on their first edit. */
export function initialGroupMembership(geometry: readonly GroupItemGeometry[]): GroupMembership {
  const membership = empty()
  for (const item of [...geometry].sort((a, b) => Number(b.kind === 'groups') - Number(a.kind === 'groups'))) {
    const parent = containingGroup(item, geometry, membership)
    if (parent !== undefined) membership[item.kind][item.id] = parent
  }
  return membership
}

/** Apply creation/drop intentions without adopting items covered by container movement. */
export function groupMembershipAfter(
  before: WorkflowDocument,
  after: WorkflowDocument,
  graphId: string,
  invocation: CommandInvocation,
  geometryFor: GroupGeometryResolver,
): GroupMembership {
  // No surviving container can own an item, regardless of its measured bounds.
  if (Object.keys(after.view.graphs[graphId]?.groups ?? {}).length === 0) return empty()
  const moved = Object.fromEntries(kinds.map((kind) => [kind, new Set<string>()])) as Record<keyof GroupMembership, Set<string>>
  let drawsGroup = false
  const collect = (command: CommandInvocation): void => {
    if (typeof command.params !== 'object' || command.params === null || Array.isArray(command.params)) return
    const p = command.params as JsonObject
    if (command.command === 'batch' && Array.isArray(p.invocations)) {
      for (const entry of p.invocations) collect(entry as unknown as CommandInvocation)
    }
    if (p.graphId !== graphId) return
    if (command.command === 'view.createGroup') drawsGroup = true
    const add = (kind: keyof GroupMembership, value: unknown): void => {
      if (typeof value === 'object' && value !== null && !Array.isArray(value))
        for (const id of Object.keys(value)) moved[kind].add(id)
    }
    if (command.command === 'node.move') add('nodes', p.positions)
    if (command.command === 'reroute.move') add('reroutes', p.positions)
    if (command.command === 'view.moveBoundaryNode' && typeof p.side === 'string') moved.boundary.add(p.side)
    if (command.command === 'view.moveGroup' && typeof p.groupId === 'string') moved.groups.add(p.groupId)
    if (command.command === 'selection.move') for (const kind of kinds) add(kind, p[kind])
  }
  collect(invocation)

  const authored = after.view.graphs[graphId]?.groupMembership !== undefined &&
    after.view.graphs[graphId]?.groupMembership !== before.view.graphs[graphId]?.groupMembership
  const beforeDef = before.graphs[graphId]
  const afterDef = after.graphs[graphId]
  const beforeView = before.view.graphs[graphId]
  const afterView = after.view.graphs[graphId]
  // Open frames project other definitions into this picture. Their members
  // remain owned by those definitions, not by the graph displaying the frame.
  const geometryInGraph = (document: WorkflowDocument): readonly GroupItemGeometry[] => {
    const def = document.graphs[graphId]
    const view = document.view.graphs[graphId]
    return geometryFor(document, graphId).filter((item) => {
      if (item.kind === 'nodes') return Object.hasOwn(def?.nodes ?? {}, item.id)
      if (item.kind === 'reroutes') return Object.hasOwn(def?.reroutes ?? {}, item.id)
      if (item.kind === 'groups') return Object.hasOwn(view?.groups ?? {}, item.id)
      return def?.boundary !== undefined && (item.id === 'inputs' || item.id === 'outputs')
    })
  }
  const canInspectGraphDirectly = (beforeView?.groupMembership !== undefined || !authored) &&
    beforeDef !== undefined && afterDef !== undefined

  let oldIds: Set<string>
  let geometry: readonly GroupItemGeometry[]
  let previous: GroupMembership

  if (canInspectGraphDirectly) {
    const directIds = (
      def: NonNullable<typeof beforeDef>,
      view: WorkflowDocument['view']['graphs'][string] | undefined,
    ): Record<keyof GroupMembership, Set<string>> => ({
      nodes: new Set(Object.keys(def.nodes)),
      reroutes: new Set(Object.keys(def.reroutes)),
      groups: new Set(Object.keys(view?.groups ?? {})),
      boundary: new Set(def.boundary ? ['inputs', 'outputs'] : []),
    })
    const oldLive = directIds(beforeDef, beforeView)
    const live = directIds(afterDef, afterView)
    previous = afterView?.groupMembership ?? beforeView?.groupMembership ?? initialGroupMembership(geometryInGraph(before))
    const anyCreated = !authored && kinds.some((kind) => [...live[kind]].some((id) => !oldLive[kind].has(id)))
    const anyMoved = kinds.some((kind) => moved[kind].size > 0)
    if (!anyCreated && !drawsGroup && !anyMoved) {
      const membership = empty()
      for (const kind of kinds) {
        for (const [id, parent] of Object.entries(previous[kind])) {
          if (live[kind].has(id) && live.groups.has(parent)) membership[kind][id] = parent
        }
      }
      return membership
    }
    oldIds = new Set(kinds.flatMap((kind) => [...oldLive[kind]].map((id) => `${kind}:${id}`)))
    const reroutesPositioned = [...moved.reroutes].every((id) => afterView?.reroutes?.[id]?.position !== undefined)
    if (!anyCreated && !drawsGroup && moved.nodes.size === 0 && moved.boundary.size === 0 && reroutesPositioned) {
      geometry = [
        ...[...live.nodes].map((id) => ({ kind: 'nodes' as const, id, x: 0, y: 0, width: 0, height: 0 })),
        ...[...live.reroutes].map((id) => {
          const pos = afterView?.reroutes?.[id]?.position ?? { x: 0, y: 0 }
          return { kind: 'reroutes' as const, id, x: pos.x, y: pos.y, width: 0, height: 0 }
        }),
        ...[...live.boundary].map((id) => ({ kind: 'boundary' as const, id, x: 0, y: 0, width: 0, height: 0 })),
        ...Object.entries(afterView?.groups ?? {}).map(([id, group]) => ({
          kind: 'groups' as const, id,
          x: group.bounds.x, y: group.bounds.y, width: group.bounds.width, height: group.bounds.height,
        })),
      ]
    } else {
      geometry = geometryInGraph(after)
    }
  } else {
    const oldGeometry = geometryInGraph(before)
    geometry = geometryInGraph(after)
    const baseline = before.view.graphs[graphId]?.groupMembership ?? initialGroupMembership(oldGeometry)
    const supplied = after.view.graphs[graphId]?.groupMembership
    previous = supplied === undefined ? baseline : before.view.graphs[graphId]?.groupMembership !== undefined ? supplied : {
      nodes: { ...baseline.nodes, ...supplied.nodes },
      reroutes: { ...baseline.reroutes, ...supplied.reroutes },
      groups: { ...baseline.groups, ...supplied.groups },
      boundary: { ...baseline.boundary, ...supplied.boundary },
    }
    oldIds = new Set(oldGeometry.map((item) => `${item.kind}:${item.id}`))
  }

  const membership = empty()
  const live = Object.fromEntries(kinds.map((kind) => [kind, new Set(geometry.filter((item) => item.kind === kind).map((item) => item.id))])) as Record<keyof GroupMembership, Set<string>>
  for (const kind of kinds) {
    for (const [id, parent] of Object.entries(previous[kind])) {
      if (live[kind].has(id) && live.groups.has(parent)) membership[kind][id] = parent
    }
  }
  const createdGroups = geometry.filter((item) => item.kind === 'groups' && !oldIds.has(`groups:${item.id}`))
  for (const item of [...geometry].sort((a, b) => Number(b.kind === 'groups') - Number(a.kind === 'groups'))) {
    const created = !authored && !oldIds.has(`${item.kind}:${item.id}`)
    const carried = [...moved.groups].some((group) => belongsToGroup(previous, item.kind, item.id, group))
    if (!created && !moved[item.kind].has(item.id)) {
      if (!authored && drawsGroup) {
        const wrapper = containingGroup(item, createdGroups, membership)
        const parent = membership[item.kind][item.id]
        // A wrapper around a group keeps that group's children beneath it.
        if (wrapper !== undefined && !(parent !== undefined && belongsToGroup(membership, 'groups', parent, wrapper)))
          membership[item.kind][item.id] = wrapper
      }
      continue
    }
    if (carried) continue
    delete membership[item.kind][item.id]
    const parent = containingGroup(item, geometry, membership)
    if (parent !== undefined) membership[item.kind][item.id] = parent
  }
  return membership
}
