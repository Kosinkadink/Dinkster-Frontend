import { boundaryItems, type BoundaryItem, type RegionContract, type WorkflowDocument } from '../format/document.js'
import { subgraphDefIdOf } from '../invariants.js'
import { occurrenceDynamicView } from '../compile/occurrence-view.js'
import { deriveBoundarySchema, type SchemaResolver } from './derive-boundary.js'
import { elaborateInterface, elabInputsOf, elabOutputsOf } from './elaborate.js'
import { catalogTypesCompatible, typesCompatible, type TypeAcceptance } from './type-relations.js'
import type { TypeExpr } from './model.js'

/** Body-facing carry partners shared by the wall control and both menus. */
export function repeatCarryPairs(input: {
  readonly document: WorkflowDocument
  readonly graphId: string
  readonly nodeId: string
  readonly instancePath: readonly string[]
  readonly resolve: SchemaResolver
  readonly typeAcceptance?: TypeAcceptance
}): readonly { readonly inputId: string; readonly outputId: string; readonly inputLabel: string; readonly outputLabel: string; readonly type: TypeExpr; readonly paired: boolean }[] {
  const node = input.document.graphs[input.graphId]?.nodes[input.nodeId]
  const region = node?.region
  const bodyId = node === undefined ? undefined : subgraphDefIdOf(node.type)
  const body = bodyId === undefined ? undefined : input.document.graphs[bodyId]
  if (node === undefined || region === undefined || body === undefined) return []
  const schema = deriveBoundarySchema(body, input.resolve).schema
  if (schema === undefined) return []
  const elab = elaborateInterface(schema, node)
  const connected = occurrenceDynamicView(input.document, input.resolve, input.instancePath).inputPorts.get(node.id) ?? []
  const wireless = new Set(boundaryItems(body.boundary, 'inputs')
    .filter((item) => item.wireHidden === true && !connected.includes(item.id)).map((item) => item.id))
  const inputs = elabInputsOf(elab).map((pin) => pin.spec)
    .filter((pin) => !region.elementPorts?.includes(pin.id) && pin.id !== region.countPort)
  const outputs = elabOutputsOf(elab).map((pin) => pin.spec).filter((pin) => pin.id !== region.untilOutput)
  return inputs.flatMap((entering) => outputs.flatMap((leaving) => {
    const role = region.outputRoles?.[leaving.id]
    const paired = role?.kind === 'state' && role.statePort === entering.id
    if (!paired && (wireless.has(entering.id) || !((input.typeAcceptance === undefined ? undefined
      : catalogTypesCompatible(leaving.type, entering.type, input.typeAcceptance)) ?? typesCompatible(leaving.type, entering.type)))) return []
    return [{ inputId: entering.id, outputId: leaving.id, inputLabel: entering.displayName ?? entering.id,
      outputLabel: leaving.displayName ?? leaving.id, type: entering.type, paired }]
  }))
}

/** The choices a Repeat pin can offer; both its field and menu use these words. */
export function repeatPinChoices(region: RegionContract, side: 'in' | 'out', port: string, list: boolean, canCarry = false): {
  readonly list: boolean
  readonly value: string
  readonly choices: readonly { readonly value: string; readonly label: string }[]
} {
  if ((side === 'in' && region.countPort === port) ||
      (side === 'out' && region.untilOutput === port))
    return { list, value: '', choices: [] }
  if (side === 'in') {
    const paired = Object.entries(region.outputRoles ?? {}).find(([, role]) => role.kind === 'state' && role.statePort === port)
    if (paired !== undefined) return { list, value: 'state', choices: [
      { value: 'state', label: `carried from ${paired[0]}` },
      { value: 'broadcast', label: 'same every time' },
    ] }
    const each = region.elementPorts?.includes(port) === true
    return { list, value: each ? 'element' : 'broadcast', choices: each || list ? [
      { value: 'element', label: 'each item' }, { value: 'broadcast', label: 'same every time' },
    ] : canCarry ? [{ value: 'broadcast', label: 'same every time' }] : [] }
  }
  const value = region.outputRoles?.[port]?.kind ?? 'gather'
  return { list, value, choices: [
    { value: 'gather', label: 'collect into a list' },
    { value: 'compact', label: 'collect, skipping empty rounds' },
    ...(list ? [{ value: 'flatten', label: "join the rounds' lists" }] : []),
    { value: 'last', label: 'last value' },
    { value: 'state', label: region.outputRoles?.[port]?.kind === 'state'
      ? `carry to ${region.outputRoles[port].statePort}` : 'Carry to next round' },
  ] }
}

export function generatedBoundaryLabel(item: BoundaryItem): string {
  return item.binds.kind === 'unbound'
    ? item.id
    : item.binds.kind === 'widgetTap'
      ? item.binds.tap as string
      : item.binds.port as string
}

/** Exact binding ids; explicit display names are resolved by the caller. */
export function defaultBoundaryLabels(items: readonly BoundaryItem[]): ReadonlyMap<string, string> {
  return new Map(items.map((item) => [item.id, generatedBoundaryLabel(item)]))
}
