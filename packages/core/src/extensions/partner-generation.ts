import { normalizedComboOptions } from '../schema/combo-options.js'
import { assetTypeId, inputsOf, type BodyRow, type InputSpec, type NodeSchema, type OptionRow } from '../schema/model.js'
import { widgetValueOf } from '../schema/widget-value.js'

type Setting = string | number | boolean

export interface PartnerWireFields {
  readonly partner?: unknown
  readonly nativeAssetInputs?: unknown
}

export interface PartnerDeclaration {
  readonly version: 1
  readonly generation: boolean
  readonly selectors: readonly string[]
  readonly presence: readonly string[]
  readonly nativeAssetInputs: Readonly<Record<string, 'IMAGE' | 'MASK'>>
  readonly unit: 'image' | 'video' | null
  readonly limits?: Readonly<Record<string, number>>
  readonly excludes?: Readonly<Record<string, readonly string[]>>
  readonly requiresSingle?: Readonly<Record<string, string>>
  readonly overrides?: Readonly<Record<string, Readonly<Record<string, Setting>>>>
}

const record = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value)

/** An estimate can carry a declared choice, never user-authored text or a remote option. */
function acceptsSetting(input: InputSpec, value: unknown, allowMissing = false): boolean {
  const widget = input.widget
  // Older schemas can expose seed as an ordinary bounded integer without a seed flag.
  if (!widget || input.type.kind !== 'concrete' || input.secret || input.seed || input.id === 'seed' ||
    input.fileReader || input.sourceFilename || widget.selection || widget.controller || widget.remote ||
    widget.editableOptions || widget.looked) return false
  const missing = allowMissing && value === undefined
  switch (widgetValueOf(widget)) {
    case 'choice': return input.type.name === 'COMBO' && normalizedComboOptions(widget).some(option => missing || option.value === value)
    case 'toggle': return input.type.name === 'BOOLEAN' && (missing || typeof value === 'boolean')
    case 'integer': {
      const { min, max } = widget.options
      return input.type.name === 'INT' && typeof min === 'number' && Number.isSafeInteger(min) &&
        typeof max === 'number' && Number.isSafeInteger(max) && min <= max &&
        (missing || (typeof value === 'number' && Number.isSafeInteger(value) && value >= min && value <= max))
    }
    default: return false
  }
}

export function isPartnerSetting(input: InputSpec, value: unknown): value is Setting {
  return acceptsSetting(input, value)
}

function validPartner(value: unknown, inputs: Map<string, InputSpec>): value is PartnerDeclaration {
  if (!record(value) || value['version'] !== 1 || typeof value['generation'] !== 'boolean' ||
    (value['unit'] !== null && value['unit'] !== 'image' && value['unit'] !== 'video')) return false
  const { selectors, presence, nativeAssetInputs, limits = {}, excludes = {}, requiresSingle = {}, overrides = {} } = value
  const names = (ids: unknown): ids is string[] => Array.isArray(ids) && new Set(ids).size === ids.length &&
    ids.every(id => typeof id === 'string' && inputs.has(id))
  if (!names(selectors) || !names(presence) || !record(nativeAssetInputs) || !record(limits) ||
    !record(excludes) || !record(requiresSingle) || !record(overrides)) return false
  for (const id of selectors) {
    const input = inputs.get(id)!
    // Authenticated-only operations can declare text and lists that never enter an estimate.
    if (presence.includes(id) || (value['generation'] && !acceptsSetting(input, input.widget?.default, true))) return false
  }
  return Object.entries(nativeAssetInputs).every(([id, atom]) => {
    const socket = inputs.get(id)?.type
    const type = socket?.kind === 'list' ? socket.element : socket
    return (atom === 'IMAGE' || atom === 'MASK') && type?.kind === 'asset' &&
      type.element.kind === 'concrete' && type.element.name === atom
  }) && Object.entries(limits).every(([id, limit]) => inputs.has(id) && typeof limit === 'number' && Number.isSafeInteger(limit) && limit > 0) &&
    Object.entries(excludes).every(([id, others]) => inputs.has(id) && names(others)) &&
    Object.entries(requiresSingle).every(([id, other]) => inputs.has(id) && typeof other === 'string' && inputs.has(other)) &&
    Object.entries(overrides).every(([id, settings]) => presence.includes(id) && record(settings) &&
      Object.entries(settings).every(([key, setting]) => selectors.includes(key) && isPartnerSetting(inputs.get(key)!, setting)))
}

/** Only the installed host catalog can attach capabilities. A standalone pack schema cannot. */
export function withPartnerDeclaration(schema: NodeSchema, entry: PartnerWireFields): NodeSchema {
  if (schema.pack !== 'dinkster-nodes-remote') return schema
  const { partner, nativeAssetInputs: admission } = entry
  if (!validPartner(partner, new Map(inputsOf(schema).map(input => [input.id, input])))) return schema
  if (!record(admission)) return { ...schema, partner }
  const widen = (row: InputSpec): InputSpec => {
    const atom = partner.nativeAssetInputs[row.id]
    if (!Object.hasOwn(partner.nativeAssetInputs, row.id) || !atom || !Object.hasOwn(admission, row.id) || admission[row.id] !== atom) return row
    const element = { kind: 'union' as const, names: [atom, assetTypeId(atom)] }
    return { ...row, type: row.type.kind === 'list' ? { kind: 'list', element } : element }
  }
  function visit(row: BodyRow): BodyRow
  function visit(row: OptionRow): OptionRow
  function visit(row: OptionRow): OptionRow {
    if (row.kind === 'section') return { ...row, rows: row.rows.map(item => visit(item)) }
    if (row.kind === 'row') return { ...row, rows: row.rows.map(item => item.kind === 'input' ? widen(item) : item) }
    return row.kind === 'input' ? widen(row) : row
  }
  return { ...schema, partner, body: schema.body.map(row => visit(row)) }
}
