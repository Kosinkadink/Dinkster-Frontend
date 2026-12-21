import type { BoundaryItem, RegionContract } from '../format/document.js'
import type { TypeExpr } from './model.js'

/** The choices a Repeat pin can offer; both its field and menu use these words. */
export function repeatPinChoices(region: RegionContract, side: 'in' | 'out', port: string, type: TypeExpr | undefined): {
  readonly value: string
  readonly choices: readonly { readonly value: string; readonly label: string }[]
} {
  if ((side === 'in' && region.countPort === port) ||
      (side === 'out' && region.untilOutput === port))
    return { value: '', choices: [] }
  if (side === 'in') {
    const paired = Object.entries(region.outputRoles ?? {}).find(([, role]) => role.kind === 'state' && role.statePort === port)
    if (paired !== undefined) return { value: 'state', choices: [
      { value: 'state', label: `carried from ${paired[0]}` },
      { value: 'broadcast', label: 'same every time' },
    ] }
    const each = region.elementPorts?.includes(port) === true
    return { value: each ? 'element' : 'broadcast', choices: each || type?.kind === 'list' ? [
      { value: 'element', label: 'each item' }, { value: 'broadcast', label: 'same every time' },
    ] : [] }
  }
  const value = region.outputRoles?.[port]?.kind ?? 'gather'
  return { value, choices: [
    { value: 'gather', label: 'collect into a list' },
    { value: 'compact', label: 'collect, skipping empty rounds' },
    ...(type?.kind === 'list' ? [{ value: 'flatten', label: "join the rounds' lists" }] : []),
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
