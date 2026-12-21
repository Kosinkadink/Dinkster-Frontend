import { memberRowsOf } from '../schema/body.js'
import {
  scopeRowsOf,
  type GroupSpec,
  type InputSpec,
  type NodeSchema,
} from '../schema/model.js'

const topGroupOf = (schema: NodeSchema, id: string): GroupSpec | undefined =>
  scopeRowsOf(schema.body).find(
    (row): row is GroupSpec => row.kind === 'group' && row.id === id,
  )

export interface InputFamily {
  readonly id: string
  readonly group: GroupSpec
  readonly template: readonly InputSpec[]
}

export interface SourceFamily {
  readonly id: string
  readonly inputs: readonly string[]
  readonly records: boolean
}

export const inputFamilyOf = (
  schema: NodeSchema,
  id: string,
): InputFamily | undefined => {
  const group = topGroupOf(schema, id)
  if (group === undefined || group.value?.kind === 'output') return undefined
  const rows = scopeRowsOf(memberRowsOf(group))
  if (rows.some((row) => row.kind !== 'input' && row.kind !== 'output'))
    return undefined
  const template = rows.filter((row): row is InputSpec => row.kind === 'input')
  return template.length === 0 ? undefined : { id, group, template }
}

/** Records retain the field name even when only one field is an input. */
export const familyInputPath = (
  family: InputFamily,
  suffix: string,
  input: string,
): string => {
  const member = `${family.id}.${suffix}`
  return family.group.value === undefined ? `${member}.${input}` : member
}

export const outputFamilyOf = (
  schema: NodeSchema,
  id: string,
): GroupSpec | undefined => {
  const group = topGroupOf(schema, id)
  return group?.value?.kind === 'output' ? group : undefined
}
