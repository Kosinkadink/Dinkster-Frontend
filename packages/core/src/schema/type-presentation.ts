import { allRowsOf, parseAssetTypeId, parseListTypeId, parseStreamTypeId, typeExprFromTypeId, type NodeSchema, type TypeExpr } from './model.js'
import { tPlural } from '../i18n/index.js'

/** Presentation names never participate in type identity or compatibility. */
export const typeDisplayAliases: Readonly<Record<string, string>> = Object.freeze(
  Object.assign(Object.create(null) as Record<string, string>, {
    'comfy.IMAGE': 'IMAGE',
    'comfy.MASK': 'MASK',
    REGION: 'regions',
    POINTS: 'points',
  }),
)

export interface TypeDisplayNames extends ReadonlyMap<string, string> {
  readonly owners?: ReadonlyMap<string, string>
  readonly records?: ReadonlyMap<string, Extract<TypeExpr, { kind: 'record' }>>
}

/** A record's declared identity is never a reader-facing name. */
export const recordTypeLabel = (type: Extract<TypeExpr, { kind: 'record' }>): string =>
  type.displayName ? `${type.displayName} record` : 'record'

const builtinProblemWords: Readonly<Record<string, readonly [string, string, string]>> = {
  IMAGE: ['image', 'an image', 'images'], MASK: ['mask', 'a mask', 'masks'],
  VIDEO: ['video', 'a video', 'videos'],
  STRING: ['text', 'text', 'text values'], INT: ['whole number', 'a whole number', 'whole numbers'],
  FLOAT: ['number', 'a number', 'numbers'], LATENT: ['latent data', 'latent data', 'latent values'],
  BOOLEAN: ['true/false value', 'a true/false value', 'true/false values'],
  MOUNT: ['place', 'a place', 'places'],
}

/**
 * Whether typeProblemWords says this type in words. A type known only by its
 * canonical id, such as `dev.gallery.mask`, has none, and a message names the
 * rows instead.
 */
export function typeHasProblemWords(type: TypeExpr, names?: TypeDisplayNames): boolean {
  switch (type.kind) {
    case 'concrete': {
      if (names?.records?.has(type.name)) return true
      const parsed = typeExprFromTypeId(type.name)
      if (parsed.kind !== 'concrete') return typeHasProblemWords(parsed, names)
      return Object.hasOwn(builtinProblemWords, typeDisplayAliases[type.name] ?? type.name) || typeAtomDisplayLabel(type.name, names) !== type.name
    }
    case 'union': return type.names.every((name) => typeHasProblemWords(typeExprFromTypeId(name), names))
    case 'variable': return type.allowedTypes?.every((allowed) => typeHasProblemWords(allowed, names)) ?? true
    case 'tuple_element': return type.element === undefined || typeHasProblemWords(type.element, names)
    case 'list': case 'asset': case 'stream': return typeHasProblemWords(type.element, names)
    default: return true
  }
}

/** Shared diagnostic words; canonical identities are not record display names. */
export function typeProblemWords(type: TypeExpr, form: 'value' | 'name' | 'plural' | 'one' = 'value', names?: TypeDisplayNames): string {
  if (type.kind === 'concrete') {
    const record = names?.records?.get(type.name)
    if (record !== undefined) return typeProblemWords(record, form, names)
    const parsed = typeExprFromTypeId(type.name)
    if (parsed.kind !== 'concrete') return typeProblemWords(parsed, form, names)
    const words = builtinProblemWords
    const shown = typeAtomDisplayLabel(type.name, names)
    const builtin = typeDisplayAliases[type.name] ?? type.name
    const [name, value, plural] = Object.hasOwn(words, builtin) ? words[builtin]! : [shown, shown, `${shown} values`]
    return form === 'name' ? name : form === 'plural' ? plural : form === 'one'
      ? `one ${builtin === 'LATENT' ? 'latent value' : builtin === 'STRING' ? 'text value' : name}` : value
  }
  if (type.kind === 'union' || type.kind === 'variable') {
    const alternatives = type.kind === 'union' ? type.names.map(typeExprFromTypeId) : type.allowedTypes ?? []
    const words = alternatives.map((allowed) => typeProblemWords(allowed, form, names))
    return words.length > 1 ? `${words.slice(0, -1).join(', ')} or ${words.at(-1)}` : words[0] ?? 'any type'
  }
  if (type.kind === 'wildcard') return 'any type'
  if (type.kind === 'record') {
    const label = recordTypeLabel(type)
    return form === 'plural' ? `${label}s` : form === 'name' ? label : `${form === 'one' ? 'one' : 'a'} ${label}`
  }
  if (type.kind === 'record_field') return 'a record field'
  if (type.kind === 'tuple_element') return type.element === undefined ? 'a value from a group' : typeProblemWords(type.element, form, names)
  if (type.kind === 'tuple') return tPlural(`typeProblem.group.${form === 'plural' ? 'plural' : form === 'name' ? 'name' : 'value'}`, type.elements.length)
  if (type.kind === 'asset') {
    const element = typeProblemWords(type.element, form === 'plural' ? 'plural' : 'name', names)
    return `${form === 'plural' || form === 'name' || element === 'latent data' || element === 'text' ? 'stored' : 'a stored'} ${element}`
  }
  return `${form === 'plural' ? `${type.kind}s` : form === 'name' ? type.kind : `a ${type.kind}`} of ${typeProblemWords(type.element, 'plural', names)}`
}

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
