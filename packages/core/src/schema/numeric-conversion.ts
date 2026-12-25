import type { InputSpec, NodeSchema, TypeExpr } from './model.js'

export const numericAtom = (type: TypeExpr): 'INT' | 'FLOAT' | undefined =>
  type.kind === 'concrete' && (type.name === 'INT' || type.name === 'FLOAT') ? type.name : undefined

export function convertsNumber(source: string | undefined, target: TypeExpr): boolean {
  const name = numericAtom(target)
  return name !== undefined && (source === 'INT' || source === 'FLOAT') && name !== source
}

function numericLimits(target: InputSpec) {
  const options = target.widget?.options
  const min = options?.['min'], max = options?.['max'], special = options?.['special']
  return {
    ...(typeof min === 'number' || typeof min === 'string' ? { min: Number(min) } : {}),
    ...(typeof max === 'number' || typeof max === 'string' ? { max: Number(max) } : {}),
    ...(Array.isArray(special) ? { special: special.map((entry) => Number(entry.value)).filter(Number.isFinite) } : {}),
  }
}

export function numericOperation(target: InputSpec) {
  const type = numericAtom(target.type) === 'INT' ? '$toInt' : '$toFloat'
  const schema: NodeSchema = { type, displayName: type, source: 'v3', category: '', isOutputNode: false, body: [
    { kind: 'input', id: 'value', type: target.type, optional: false },
    { kind: 'input', id: 'limits', type: { kind: 'concrete', name: 'DICT' }, optional: true },
    { kind: 'output', id: 'result', type: target.type },
  ] }
  return { type, schema, limits: numericLimits(target) }
}

/** Only for a cross-type edge. Typed literals cannot embed a large decimal integer. */
export function convertNumber(value: unknown, target: InputSpec): number | undefined {
  if (typeof value !== 'number' || !Number.isFinite(value) || Math.abs(value) > Number.MAX_SAFE_INTEGER) return undefined
  const result = numericAtom(target.type) === 'INT' ? Math.trunc(value) || 0 : value
  const { min, max, special } = numericLimits(target)
  if (special?.includes(result)) return result
  if (min !== undefined && result < min) return undefined
  if (max !== undefined && result > max) return undefined
  return result
}
