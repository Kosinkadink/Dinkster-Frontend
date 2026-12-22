/**
 * Native type relations. Catalog-backed incompatibilities can refuse a run,
 * but documents stay loadable and fixable. Relations without a catalog stay
 * advisory; structural invariants are what document commands enforce.
 */

import { canonicalTypeIdOf, cardinalityOf, listTypeId, outputsOf, parseAssetTypeId, parseListTypeId, parseStreamTypeId, typeExprFromTypeId, type Cardinality, type InputSpec, type NodeSchema, type OutputSpec, type RecordField, type TypeExpr } from './model.js'
import { convertsNumber, numericAtom } from './numeric-conversion.js'

/** A file-to-file tap stays a file; a content tap selects the ordinary reader output. */
export function fileTapOutput(input: InputSpec, target: TypeExpr | undefined, resolve: (type: string) => NodeSchema | undefined): OutputSpec | undefined {
  const reader = input.fileReader
  if (reader === undefined) return undefined
  const element = target?.kind === 'list' ? target.element : target
  if (element?.kind === 'concrete' && element.name === 'ASSET' || element?.kind === 'union' && element.names.includes('ASSET')) return undefined
  const schema = resolve(reader.nodeType)
  if (schema === undefined) return undefined
  const outputs = outputsOf(schema)
  const preferred = outputs.find((output) => output.id === reader.output)
  if (preferred && (target === undefined || typesDirectlyCompatible(preferred.type, target))) return preferred
  return outputs.find((output) => target !== undefined && typesDirectlyCompatible(output.type, target))
}

export const containsRecord = (type: TypeExpr): boolean => type.kind === 'record' ||
  ((type.kind === 'list' || type.kind === 'asset' || type.kind === 'stream') && containsRecord(type.element)) ||
  (type.kind === 'tuple' && type.elements.some(containsRecord))

/** Declared fields are checked without reading values or converting their types. */
export function recordConnectionProblem(
  from: TypeExpr,
  to: TypeExpr,
): { readonly expected: TypeExpr; readonly actual?: TypeExpr; readonly fields: readonly RecordField[] } | undefined {
  const visit = (actual: TypeExpr, expected: TypeExpr, fields: readonly RecordField[]): ReturnType<typeof recordConnectionProblem> => {
    if (actual.kind === 'wildcard' || actual.kind === 'variable' || expected.kind === 'wildcard' || expected.kind === 'variable') return undefined
    if (expected.kind === 'record') {
      if (actual.kind !== 'record') return { expected, actual, fields }
      const sameRecord = actual.name === expected.name
      for (const wanted of expected.fields) {
        const found = actual.fields.find((field) => sameRecord ? field.id === wanted.id : field.name === wanted.name)
        const path = [...fields, wanted]
        if (found === undefined) return { expected: wanted.type, fields: path }
        const nested = visit(found.type, wanted.type, path)
        if (nested !== undefined) return nested
        if (wanted.type.kind !== 'record' && !recordFieldTypeFits(found.type, wanted.type)) {
          return { expected: wanted.type, actual: found.type, fields: path }
        }
      }
    } else if (actual.kind === 'record' && !['wildcard', 'variable', 'union'].includes(expected.kind)) {
      return { expected, actual, fields }
    } else if (actual.kind === expected.kind) {
      if ((actual.kind === 'list' || actual.kind === 'asset' || actual.kind === 'stream') && 'element' in expected) {
        return visit(actual.element, expected.element!, fields)
      }
      if (actual.kind === 'tuple' && expected.kind === 'tuple' && actual.elements.length === expected.elements.length) {
        for (const [index, element] of actual.elements.entries()) {
          const problem = visit(element, expected.elements[index]!, fields)
          if (problem !== undefined) return problem
        }
      }
    }
    return undefined
  }
  return visit(from, to, [])
}

export const recordFieldTypeFits = (from: TypeExpr, to: TypeExpr): boolean => {
  if (from.kind !== to.kind) return false
  if (from.kind === 'record' && to.kind === 'record') return recordConnectionProblem(from, to) === undefined
  if ((from.kind === 'list' || from.kind === 'asset' || from.kind === 'stream') && 'element' in to) return recordFieldTypeFits(from.element, to.element!)
  if (from.kind === 'tuple' && to.kind === 'tuple') return from.elements.length === to.elements.length && from.elements.every((element, index) => recordFieldTypeFits(element, to.elements[index]!))
  if (from.kind === 'wildcard') return true
  return canonicalTypeIdOf(from) !== undefined && canonicalTypeIdOf(from) === canonicalTypeIdOf(to)
}

/** Incoming atom acceptance and coercion providers from the pinned engine catalog. */
export interface TypeAcceptance {
  readonly atoms: Readonly<Record<string, readonly string[]>>
  readonly assetDecoders: readonly string[]
  readonly batchMerges: readonly string[]
}

/** Undefined leaves unresolved producer types to the constraint solver. */
export function catalogTypesCompatible(from: TypeExpr, to: TypeExpr, facts: TypeAcceptance): boolean | undefined {
  const hasVariable = (type: TypeExpr): boolean => type.kind === 'variable' || type.kind === 'tuple_element' ||
    (type.kind === 'tuple' && type.elements.some(hasVariable)) ||
    ((type.kind === 'list' || type.kind === 'asset' || type.kind === 'stream') && hasVariable(type.element))
  if (hasVariable(from) || to.kind === 'tuple_element') return undefined
  if (typesDirectlyCompatible(from, to)) return true
  const sources = atomNamesOf(from)
  if (sources === undefined) return undefined
  return sources.some((source) => catalogAdmittedTypeIds(source, to, facts).length > 0)
}

/** Runtime spellings after input admission, before worker-side variable binding. */
export function catalogAdmittedTypeIds(source: string, to: TypeExpr, facts: TypeAcceptance): readonly string[] {
  if (convertsNumber(source, to)) return [numericAtom(to)!]
  if (typesDirectlyCompatible(typeExprFromTypeId(source), to)) return [source]
  // Equivalence belongs to the runtime atom, never recursively to wrappers.
  const counterparts = (atomNamesOf(to) ?? []).filter((destination) =>
    Object.hasOwn(facts.atoms, destination) && facts.atoms[destination]!.includes(source))
  if (counterparts.length > 0) return counterparts
  const decoded = parseAssetTypeId(source)
  if (decoded !== undefined) return facts.assetDecoders.includes(decoded) && typesDirectlyCompatible(typeExprFromTypeId(decoded), to) ? [decoded] : []
  const element = parseListTypeId(source)
  const target = element === undefined ? undefined : parseAssetTypeId(element)
  if (target === undefined || !facts.assetDecoders.includes(target)) return []
  const lifted = listTypeId(target)
  if (typesDirectlyCompatible(typeExprFromTypeId(lifted), to)) return [lifted]
  return cardinalityOf(to) === 'scalar' && parseListTypeId(target) === undefined && facts.batchMerges.includes(target) && typesDirectlyCompatible(typeExprFromTypeId(target), to) ? [target] : []
}

/** A whole-list input selects its list element type only for a list source. */
export const admittedInputType = (type: TypeExpr, acceptsList: boolean | string | undefined, sourceCardinality: Cardinality): TypeExpr =>
  acceptsList && type.kind !== 'list' && sourceCardinality === 'list'
    ? { kind: 'list', element: typeof acceptsList === 'string' ? { kind: 'concrete', name: acceptsList } : type }
    : type

/**
 * The concrete atom names a type expression can denote; undefined means
 * unrestricted (wildcard, an unconstrained variable, or an OPEN structured
 * type - one whose element is not recursively closed). Closed lists/assets
 * denote their canonical 'list<...>'/'asset<...>' id, so they participate in
 * atom-set arithmetic like any other atom. Callers that must distinguish
 * "open list" from "anything" check `kind === 'list'` / cardinality
 * separately (the solver does). Shared by advisory compatibility checks and
 * the solver's domain math.
 */
export const atomNamesOf = (t: TypeExpr): readonly string[] | undefined => {
  switch (t.kind) {
    case 'concrete':
    case 'record':
      return [t.name]
    case 'union':
      return t.names
    case 'wildcard':
      return undefined // matches anything
    case 'variable':
      if (!t.allowedTypes || t.allowedTypes.length === 0) return undefined
      return t.allowedTypes.flatMap((a) => atomNamesOf(a) ?? [])
    case 'tuple_element':
    case 'record_field':
      return undefined
    case 'tuple': {
      const positions = t.elements.map(atomNamesOf)
      if (positions.some((position) => position === undefined)) return undefined
      return positions.reduce<string[][]>((products, position) => products.flatMap((product) => position!.map((atom) => [...product, atom])), [[]])
        .map((product) => `tuple<${product.join(',')}>`)
    }
    case 'list':
    case 'asset':
    case 'stream': {
      if (t.kind === 'list' && t.element.kind === 'wildcard') return [listTypeId('*')]
      // list<union(A,B)> denotes {list<A>, list<B>} - element atoms lifted
      // through the constructor (recursively, so nested closed structures
      // yield 'list<asset<...>>' and kin). Open element -> undefined (NOT
      // "all atoms": structural checks in typesCompatible/the solver keep an
      // open list from matching scalars).
      const inner = atomNamesOf(t.element)
      return inner === undefined ? undefined : inner.map((name) => `${t.kind}<${name}>`)
    }
  }
}

/**
 * Can an output of type `from` legally feed an input of type `to`?
 * Wildcards and unconstrained variables match everything. Cardinality is
 * structural: a definitely-list side never feeds a definitely-scalar side
 * (no implicit coercion, DESIGN 3.13). List-vs-list recurses on elements;
 * otherwise the concrete name sets must intersect. On top of the direct
 * check, the ONE engine-side asset coercion step (typed assets, wire v12)
 * is legal: see assetCoercible.
 */
export function typesCompatible(from: TypeExpr, to: TypeExpr): boolean {
  return convertsNumber(numericAtom(from), to) || typesDirectlyCompatible(from, to) || assetCoercible(from, to)
}

/** Direct compatibility without the engine's optional asset coercion step. */
export function typesDirectlyCompatible(from: TypeExpr, to: TypeExpr): boolean {
  if (from.kind === 'wildcard' || to.kind === 'wildcard') return true
  if (from.kind !== 'variable' && to.kind !== 'variable' && recordConnectionProblem(from, to) !== undefined) return false
  if (from.kind === 'record' && to.kind === 'record') return true
  if (from.kind === 'tuple' && to.kind === 'tuple') {
    return from.elements.length === to.elements.length && from.elements.every((element, index) => typesDirectlyCompatible(element, to.elements[index]!))
  }
  if ((from.kind === 'tuple' || to.kind === 'tuple') && from.kind !== 'variable' && to.kind !== 'variable') return false
  const ca = cardinalityOf(from)
  const cb = cardinalityOf(to)
  if (ca !== 'unknown' && cb !== 'unknown' && ca !== cb) return false
  if (from.kind === to.kind && (from.kind === 'list' || from.kind === 'asset' || from.kind === 'stream'))
    return typesDirectlyCompatible(from.element, (to as TypeExpr & { kind: 'list' | 'asset' | 'stream' }).element)
  // One structured side against a closed atom set: peel the constructor and
  // compare elements (atoms that don't parse as that constructor's ids
  // can't match it). Same shape for list and asset.
  for (const kind of ['list', 'asset', 'stream'] as const) {
    if (from.kind !== kind && to.kind !== kind) continue
    const structured = from.kind === kind ? (from as TypeExpr & { kind: 'list' | 'asset' | 'stream' }) : (to as TypeExpr & { kind: 'list' | 'asset' | 'stream' })
    const other = from.kind === kind ? to : from
    if (other.kind === 'list' || other.kind === 'asset' || other.kind === 'stream') return false
    const atoms = atomNamesOf(other)
    if (atoms === undefined) return true // unconstrained variable
    const parse = kind === 'list' ? parseListTypeId : kind === 'asset' ? parseAssetTypeId : parseStreamTypeId
    const elems = atoms.map(parse).filter((n): n is string => n !== undefined)
    return elems.some((n) => typesDirectlyCompatible(structured.element, typeExprFromTypeId(n)))
  }
  const a = atomNamesOf(from)
  const b = atomNamesOf(to)
  if (a === undefined || b === undefined) return true
  return a.some((n) => b.includes(n))
}

/**
 * The type ids the ONE engine-side asset coercion step can turn a value of
 * `typeId` into at input resolution (typed assets, backend joint contract):
 * decode asset<T> -> [T], lift/merge list<asset<T>> -> [list<T>, T] (merge
 * is registry-gated server-side; the frontend cannot see the merge-provider
 * registry, so it is treated as maybe-legal here and the server refuses a
 * missing provider at document validation). Everything else -> []. The
 * SINGLE owner of the coercion vocabulary on this side of the wire.
 */
export const coercionTargetsOf = (typeId: string): readonly string[] => {
  const decode = parseAssetTypeId(typeId)
  if (decode !== undefined) return [decode]
  const inner = parseListTypeId(typeId)
  const element = inner === undefined ? undefined : parseAssetTypeId(inner)
  return element === undefined ? [] : [listTypeId(element), element]
}

/**
 * Can the one asset coercion step bridge `from` into `to`? Directional
 * (outputs are never coerced) and strictly single-step: coerced forms are
 * compared DIRECTLY, so asset<asset<T>> chains never pass. Structured
 * (possibly OPEN) forms peel the constructor - asset<T> can feed a concrete
 * input by binding T - while closed atom forms (canonical parametric ids out
 * of resolved variables or union members) go through coercionTargetsOf. The
 * registry-gated merge (list<asset<T>> -> scalar T) counts as maybe-legal:
 * the merge-provider registry is server-side, so backend document validation
 * owns the final refusal.
 */
export function assetCoercible(from: TypeExpr, to: TypeExpr): boolean {
  // Structural forms first: peel the constructor, compare DIRECTLY (the
  // recursion never re-enters coercion, keeping the single-step limit).
  if (from.kind === 'asset') return typesDirectlyCompatible(from.element, to) // decode
  if (from.kind === 'list' && from.element.kind === 'asset') {
    const decoded = from.element.element
    return (
      typesDirectlyCompatible({ kind: 'list', element: decoded }, to) || // lift
      typesDirectlyCompatible(decoded, to) // registry-gated merge
    )
  }
  const fromAtoms = atomNamesOf(from)
  if (fromAtoms === undefined) return false
  return fromAtoms.some((fa) =>
    coercionTargetsOf(fa).some((target) => typesDirectlyCompatible(typeExprFromTypeId(target), to)),
  )
}
