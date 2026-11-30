import { allRowsOf, parseAssetTypeId, parseListTypeId, parseStreamTypeId, type NodeSchema, type TypeExpr } from './model.js'

/** Presentation names never participate in type identity or compatibility. */
export const typeDisplayAliases: Readonly<Record<string, string>> = Object.freeze(
  Object.assign(Object.create(null) as Record<string, string>, {
    'comfy.IMAGE': 'IMAGE',
    'comfy.MASK': 'MASK',
  }),
)

export interface TypeDisplayNames extends ReadonlyMap<string, string> {
  readonly owners?: ReadonlyMap<string, string>
  readonly records?: ReadonlyMap<string, Extract<TypeExpr, { kind: 'record' }>>
}

/** A record's declared identity is never a reader-facing name. */
export const recordTypeLabel = (type: Extract<TypeExpr, { kind: 'record' }>): string =>
  type.displayName ? `${type.displayName} record` : 'record'

/** Names and provenance belong to one catalog snapshot, never to storage providers. */
export function typeDisplayNamesForCatalog(
  owners: ReadonlyMap<string, string | null>,
  installedPacks: ReadonlySet<string>,
  schemas: Iterable<NodeSchema> = [],
): TypeDisplayNames {
  const names = new Map<string, string>()
  const packOwners = new Map<string, string>()
  for (const [id, owner] of owners) {
    const alias = typeDisplayAliases[id]
    const label = alias ?? (owner !== null && id.startsWith(`${owner}.`) ? id.slice(owner.length + 1) : id)
    names.set(id, label)
    if (alias === undefined && owner !== null && owner !== 'core' && installedPacks.has(owner)) packOwners.set(id, owner)
  }
  const records = new Map<string, Extract<TypeExpr, { kind: 'record' }>>()
  const visit = (type: TypeExpr): void => {
    if (type.kind === 'record') {
      const prior = records.get(type.name)
      if (prior === undefined || !prior.displayName && type.displayName) {
        records.set(type.name, type)
        names.set(type.name, recordTypeLabel(type))
      }
      for (const field of type.fields) visit(field.type)
    } else if (type.kind === 'list' || type.kind === 'asset' || type.kind === 'stream') visit(type.element)
    else if (type.kind === 'tuple') for (const element of type.elements) visit(element)
    else if (type.kind === 'variable') for (const allowed of type.allowedTypes ?? []) visit(allowed)
  }
  for (const schema of schemas) for (const row of allRowsOf(schema.body)) {
    if (row.kind === 'input' || row.kind === 'output' || row.kind === 'state') visit(row.type)
    else if (row.kind === 'typeChoice') {
      if (row.type !== undefined) visit(row.type)
      for (const variant of row.variants ?? []) visit(variant.type)
    }
  }
  return Object.assign(names, { owners: packOwners, records })
}

export function typeAtomDisplayLabel(id: string, names?: TypeDisplayNames): string {
  return typeDisplayAliases[id] ?? names?.get(id) ?? id
}

/** A wrapper keeps its element's provenance; an unowned atom has none. */
export function typeIdOwner(id: string, names?: TypeDisplayNames): string | undefined {
  const inner = parseListTypeId(id) ?? parseAssetTypeId(id) ?? parseStreamTypeId(id)
  return inner === undefined ? names?.owners?.get(id) : typeIdOwner(inner, names)
}

/** Only names shared by distinct atoms in this list need trailing ownership. */
export function typeListOwners(ids: readonly string[], names?: TypeDisplayNames): ReadonlyMap<string, string> {
  const atomOf = (id: string): string => {
    const inner = parseListTypeId(id) ?? parseAssetTypeId(id) ?? parseStreamTypeId(id)
    return inner === undefined ? id : atomOf(inner)
  }
  const twins = new Map<string, Set<string>>()
  for (const id of ids) {
    const atom = atomOf(id)
    const label = typeAtomDisplayLabel(atom, names)
    const atoms = twins.get(label) ?? new Set<string>()
    atoms.add(atom)
    twins.set(label, atoms)
  }
  return new Map(ids.flatMap((id) => {
    const owner = typeIdOwner(id, names)
    return owner !== undefined && twins.get(typeAtomDisplayLabel(atomOf(id), names))!.size > 1 ? [[id, owner]] : []
  }))
}
