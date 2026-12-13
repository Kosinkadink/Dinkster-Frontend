/**
 * Boundary address helpers shared by compilation, occurrence views,
 * invariants and commands: selecting the boundary item an instance address
 * names, and projecting promoted editable menus onto inner nodes.
 */

import type { BoundaryItem, ConstructBoundaryBinding, DynamicPortState, GraphDef, Json, NodeData } from '../format/document.js'
import type { NodeId } from '../ids.js'
import { constructRowOf, deriveBoundarySchema, innerMemberKey, interiorMembersOf, outerMemberKey, resolveBoundaryRoute } from '../schema/derive-boundary.js'
import { elaborateInterface, elabInputsOf } from '../schema/elaborate.js'
import { scopeRowsOf, type NodeSchema } from '../schema/model.js'
import { boundaryItems } from '../format/document.js'

/** Project schema-opted-in menus through promoted inputs without changing values. */
export function projectEditableOptions(
  child: GraphDef,
  instanceDynamic: Readonly<Record<string, DynamicPortState>> | undefined,
  resolveNode: (node: NodeData) => NodeSchema | undefined,
): ReadonlyMap<NodeId, Readonly<Record<string, DynamicPortState>>> {
  const projected = new Map<NodeId, Readonly<Record<string, DynamicPortState>>>()
  if (!Object.values(instanceDynamic ?? {}).some((state) => state.options !== undefined)) return projected
  const claimed = new Map<NodeId, Set<string>>()
  const schema = deriveBoundarySchema(child, () => undefined, undefined, resolveNode).schema
  const unavailable = new Set(scopeRowsOf(schema?.body ?? []).flatMap((row) =>
    (row.kind === 'input' || row.kind === 'output') && row.unavailable !== undefined ? [row.id] : []))
  for (const item of boundaryItems(child.boundary, 'inputs') ?? []) {
    if (schema === undefined || unavailable.has(item.id)) continue
    if (item.promoted !== true || item.binds.kind !== 'port') continue
    const options = instanceDynamic?.[item.id]?.options
    if (options === undefined) continue
    const primary = child.nodes[item.binds.node]
    const primarySchema = primary && resolveNode(primary)
    const primaryRoute = primarySchema && resolveBoundaryRoute(primarySchema, item.binds, 'input')
    if (!primaryRoute?.ok || primaryRoute.route.terminal.kind !== 'port' ||
      primaryRoute.route.terminal.slot.kind !== 'input' || !primaryRoute.route.terminal.slot.widget?.editableOptions) continue
    for (const binding of [item.binds, ...(item.alsoBinds ?? [])]) {
      if (binding.kind !== 'port') continue
      const target = child.nodes[binding.node]
      const schema = target && resolveNode(target)
      const route = schema && resolveBoundaryRoute(schema, binding, 'input')
      if (!target || !route?.ok || route.route.terminal.kind !== 'port' ||
        route.route.terminal.slot.kind !== 'input' || !route.route.terminal.slot.widget?.editableOptions) continue
      const key = binding.port
      let keys = claimed.get(target.id)
      if (!keys) claimed.set(target.id, (keys = new Set()))
      if (keys.has(key)) continue
      keys.add(key)
      projected.set(target.id, overlayPortDynamic(projected.get(target.id) ?? target.dynamic,
        binding.port, { options }))
    }
  }
  return projected
}

// ---------------------------------------------------------------------------
// Boundary item selection (the ONE interpreter of instance addresses)
// ---------------------------------------------------------------------------

export interface BoundaryAddr {
  readonly port: string
}

export type BoundaryMatch =
  | { readonly ok: true; readonly item: BoundaryItem }
  | { readonly ok: false; readonly code: 'missing' | 'ambiguous'; readonly message: string }

/** Mixed constructs keep one input entry while exposing output descendants. */
export function boundaryOutputCandidates(boundary: GraphDef['boundary']): readonly BoundaryItem[] {
  return [
    ...boundaryItems(boundary, 'outputs'),
    ...boundaryItems(boundary, 'inputs').filter((item) => item.binds.kind === 'construct'),
  ]
}

/**
 * Select THE boundary item an instance-side address refers to: the address
 * is exactly the item's id (the INSTANCE-side port is a plain static port
 * even when its inner binding targets a group member row), or a row inside a
 * construct the item shows whole.
 * Every candidate is enumerated and exactly one must fit.
 */
export function matchBoundaryItem(items: readonly BoundaryItem[], addr: BoundaryAddr): BoundaryMatch {
  const candidates = items.filter((i) => addr.port === i.id || (i.binds.kind === 'construct' && addr.port.startsWith(`${i.id}.`)))
  if (candidates.length === 1) return { ok: true, item: candidates[0]! }
  if (candidates.length === 0) {
    return {
      ok: false,
      code: 'missing',
      message: `no boundary item matches '${addr.port}'`,
    }
  }
  return {
    ok: false,
    code: 'ambiguous',
    message: `address '${addr.port}' matches ${candidates.length} boundary items (${candidates.map((c) => `'${c.id}'`).join(', ')}); boundary ids collide`,
  }
}

/** Overlay authored port state at its flattened id, keeping the state beside it. */
export function overlayPortDynamic(
  base: Readonly<Record<string, DynamicPortState>> | undefined,
  constructPath: string,
  authored: Pick<DynamicPortState, 'selected' | 'options'>,
): Readonly<Record<string, DynamicPortState>> {
  return { ...base, [constructPath]: { ...base?.[constructPath], ...authored } }
}

// ---------------------------------------------------------------------------
// Whole constructs shown on a subgraph node
// ---------------------------------------------------------------------------

/**
 * Where an address a subgraph node holds under a construct row lands on the
 * inner node: the same rows under the inner construct's flattened id, with a
 * member the subgraph node owns moved past the definition's own members.
 * Undefined when the address names no member the inner node can make.
 */
export function innerConstructAddress(
  child: GraphDef,
  binding: ConstructBoundaryBinding,
  itemId: string,
  outerPort: string,
  resolveNode: (node: NodeData) => NodeSchema | undefined,
): string | undefined {
  if (outerPort !== itemId && !outerPort.startsWith(`${itemId}.`)) return undefined
  return constructAt(child, binding, resolveNode)?.inner(itemId, outerPort)
}

/**
 * The address on the subgraph node that holds an inner address under a
 * construct it shows whole: the inverse of innerConstructAddress. Undefined
 * for an address outside the construct or in a member the definition owns.
 */
export function outerConstructAddress(
  child: GraphDef,
  binding: ConstructBoundaryBinding,
  itemId: string,
  innerPort: string,
  resolveNode: (node: NodeData) => NodeSchema | undefined,
): string | undefined {
  if (innerPort !== binding.port && !innerPort.startsWith(`${binding.port}.`)) return undefined
  return constructAt(child, binding, resolveNode)?.outer(itemId, innerPort)
}

function constructAt(
  child: GraphDef,
  binding: ConstructBoundaryBinding,
  resolveNode: (node: NodeData) => NodeSchema | undefined,
): {
  readonly target: NodeData
  readonly schema: NodeSchema
  readonly row: NonNullable<ReturnType<typeof constructRowOf>>
  readonly inner: (itemId: string, port: string) => string | undefined
  readonly outer: (itemId: string, port: string) => string | undefined
} | undefined {
  const target = child.nodes[binding.node]
  const schema = target && resolveNode(target)
  const route = schema && resolveBoundaryRoute(schema, binding, undefined, target.values, target.dynamic)
  const row = route?.ok ? constructRowOf(route.route) : undefined
  if (row === undefined) return undefined
  // Every address in one projection reads the same definition and member order.
  const interior = row.kind === 'group' ? interiorMembersOf(row, target!, binding.port, child) : undefined
  return {
    target: target!, schema: schema!, row,
    inner: (itemId, port) => {
      if (port !== itemId && !port.startsWith(`${itemId}.`)) return undefined
      const rest = port.slice(itemId.length)
      if (row.kind !== 'group' || rest === '') return `${binding.port}${rest}`
      const [, key, ...more] = rest.split('.')
      const inner = innerMemberKey(row, interior!, key!)
      return inner === undefined ? undefined : [binding.port, inner, ...more].join('.')
    },
    outer: (itemId, port) => {
      if (port !== binding.port && !port.startsWith(`${binding.port}.`)) return undefined
      const rest = port.slice(binding.port.length)
      if (row.kind !== 'group' || rest === '') return `${itemId}${rest}`
      const [, key, ...more] = rest.split('.')
      const outer = outerMemberKey(row, interior!, key!)
      return outer === undefined ? undefined : [itemId, outer, ...more].join('.')
    },
  }
}

export interface ConstructProjection {
  /** Inner node -> its whole dynamic state with the subgraph node's own state in place. */
  readonly dynamic: ReadonlyMap<NodeId, Readonly<Record<string, DynamicPortState>>>
  /** Inner node -> its whole values with the subgraph node's own values in place. */
  readonly values: ReadonlyMap<NodeId, Readonly<Record<string, Json>>>
  /** Inner node -> inner value key -> the subgraph node's value key that holds it. */
  readonly owners: ReadonlyMap<NodeId, ReadonlyMap<string, string>>
}

/**
 * Put one subgraph node's state into its definition's inner nodes for one
 * occurrence: what it stores under each construct it shows whole, and the
 * value of each field it shows. The definition's members come first in each
 * group; the subgraph node's own follow. Nothing here is saved.
 */
export function projectConstructs(
  child: GraphDef,
  instance: Pick<NodeData, 'values' | 'dynamic'>,
  resolveNode: (node: NodeData) => NodeSchema | undefined,
  base: ReadonlyMap<string, Readonly<Record<string, DynamicPortState>>> = new Map(),
): ConstructProjection {
  const dynamic = new Map<NodeId, Record<string, DynamicPortState>>()
  const values = new Map<NodeId, Record<string, Json>>()
  const owners = new Map<NodeId, Map<string, string>>()
  const projectedConstructs: { target: NodeData; schema: NodeSchema; bindings: {
    outer: (itemId: string, port: string) => string | undefined; itemId: string
  }[] }[] = []
  const schema = deriveBoundarySchema(child, () => undefined, undefined, resolveNode).schema
  const unavailable = new Set(scopeRowsOf(schema?.body ?? []).flatMap((row) =>
    (row.kind === 'input' || row.kind === 'output') && row.unavailable !== undefined && !row.unavailable.inactive ? [row.id] : []))
  const dynamicOf = (node: NodeData): Record<string, DynamicPortState> => {
    let found = dynamic.get(node.id)
    if (!found) dynamic.set(node.id, (found = { ...(base.get(node.id) ?? node.dynamic) }))
    return found
  }
  const valuesOf = (node: NodeData): Record<string, Json> => {
    let found = values.get(node.id)
    if (!found) values.set(node.id, (found = { ...node.values }))
    return found
  }
  const own = (node: NodeData, key: string, owner: string): void => {
    let byKey = owners.get(node.id)
    if (!byKey) owners.set(node.id, (byKey = new Map()))
    if (!byKey.has(key)) byKey.set(key, owner)
  }
  const write = (node: NodeData, key: string, value: Json, owner: string): void => {
    valuesOf(node)[key] = value
    own(node, key, owner)
  }
  for (const item of [...(boundaryItems(child.boundary, 'inputs') ?? []), ...(boundaryItems(child.boundary, 'outputs') ?? [])]) {
    if (schema === undefined || unavailable.has(item.id)) continue
    if (boundaryItems(child.boundary, 'inputs').some((input) => input.id === item.id) &&
        item.binds.kind === 'port' && !item.alsoBinds?.length) {
      const binding = item.binds
      const found = constructAt(child, { kind: 'construct', node: binding.node, port: binding.port }, resolveNode)
      if (found?.row.kind === 'typeChoice' && found.row.variants !== undefined) {
        const selected = instance.dynamic?.[item.id]?.selected
        if (selected !== undefined) dynamicOf(found.target)[binding.port] = {
          ...dynamicOf(found.target)[binding.port], selected,
        }
        own(found.target, binding.port, item.id)
      }
    }
    if (item.binds.kind === 'port' && item.promoted === true && Object.hasOwn(instance.values, item.id)) {
      // A field the subgraph node shows reaches its inner field before the
      // inner node's formulas read it, as a group count or a choice leader does.
      for (const binding of [item.binds, ...(item.alsoBinds ?? [])]) {
        if (binding.kind !== 'port' || binding.viaReroute !== undefined) continue
        const target = child.nodes[binding.node]
        if (target !== undefined) write(target, binding.port, instance.values[item.id]!, item.id)
      }
      continue
    }
    if (item.binds.kind !== 'construct') continue
    const under = (key: string): boolean => key === item.id || key.startsWith(`${item.id}.`)
    for (const binding of [item.binds, ...(item.alsoBinds ?? [])]) {
      if (binding.kind !== 'construct') continue
      const found = constructAt(child, binding, resolveNode)
      if (found === undefined) continue
      const { target, schema, row } = found
      const interior = row.kind === 'group' ? interiorMembersOf(row, target, binding.port, child) : undefined
      const map = (key: string): string | undefined => found.inner(item.id, key)
      const outerOf = (key: string): string | undefined => found.outer(item.id, key)
      if (row.kind === 'group' && typeof row.grows === 'string') {
        // A member the subgraph node owns starts empty: what the definition
        // stores at that place inside is not the subgraph node's.
        const owned = (key: string): boolean => key.startsWith(`${binding.port}.`) && outerOf(key) !== undefined
        for (const key of Object.keys(values.get(target.id) ?? target.values)) if (owned(key)) delete valuesOf(target)[key]
        for (const key of Object.keys(dynamic.get(target.id) ?? base.get(target.id) ?? target.dynamic ?? {})) if (owned(key)) delete dynamicOf(target)[key]
      }
      for (const [key, state] of Object.entries(instance.dynamic ?? {})) {
        if (!under(key)) continue
        const innerKey = map(key)
        if (innerKey === undefined) continue
        const into = dynamicOf(target)
        if (key === item.id && row.kind === 'group' && interior !== undefined) {
          const ownMembers = (state.members ?? []).flatMap((member) => innerMemberKey(row, interior, member) ?? [])
          const labels = Object.entries(state.memberLabels ?? {}).flatMap(([member, label]) => {
            const moved = innerMemberKey(row, interior, member)
            return moved === undefined ? [] : [[moved, label] as const]
          })
          const { seq: _seq, members: _members, memberLabels: _labels, ...rest } = state
          const previous = into[innerKey]
          into[innerKey] = {
            ...previous,
            ...rest,
            members: [...interior.members, ...ownMembers],
            ...(labels.length > 0 || previous?.memberLabels !== undefined
              ? { memberLabels: { ...previous?.memberLabels, ...Object.fromEntries(labels) } }
              : {}),
          }
        } else {
          into[innerKey] = { ...into[innerKey], ...state }
        }
      }
      for (const [key, value] of Object.entries(instance.values)) {
        if (!under(key)) continue
        const innerKey = map(key)
        if (innerKey !== undefined) write(target, innerKey, value, key)
      }
      // Every row of the construct is the subgraph node's, stored there or
      // not: an edit inside writes it outside, never into the definition.
      if (row.kind !== 'group') own(target, binding.port, item.id)
      const previous = projectedConstructs.at(-1)
      const projected = { outer: found.outer, itemId: item.id }
      if (previous?.target === target && previous.schema === schema) previous.bindings.push(projected)
      else projectedConstructs.push({ target, schema, bindings: [projected] })
    }
  }
  let ownersResolved = false
  return { dynamic, values, get owners() {
    // Compilation needs projected state, not the editor's write-back addresses.
    if (!ownersResolved) {
      // Consecutive bindings read the same final node state; preserve their ownership order.
      for (const { target, schema, bindings } of projectedConstructs) {
        const dynamicNow = dynamic.get(target.id) ?? base.get(target.id) ?? target.dynamic
        const shown = elaborateInterface(schema, {
          id: target.id,
          values: values.get(target.id) ?? target.values,
          ...(dynamicNow !== undefined ? { dynamic: dynamicNow } : {}),
          ...(target.additionalInputs !== undefined ? { additionalInputs: target.additionalInputs } : {}),
        })
        const keys = [...elabInputsOf(shown).map((input) => input.address.port), ...shown.constructs]
        for (const { outer, itemId } of bindings) for (const key of keys) {
          const address = outer(itemId, key)
          if (address !== undefined) own(target, key, address)
        }
      }
      ownersResolved = true
    }
    return owners
  } }
}
