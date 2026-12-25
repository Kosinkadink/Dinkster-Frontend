import { describe, expect, it } from 'vitest'
import { inputsOf } from '../src/schema/model.js'
import { DINKSTER_SCHEMA_WIRE_VERSION, parseDinksterNodes } from '../src/schema/dinkster-wire.js'

const catalog = (widget: unknown) => ({
  dinkster: { version: 'test', schemaWire: DINKSTER_SCHEMA_WIRE_VERSION },
  nodes: {
    'pack.custom': {
      schemaVersion: DINKSTER_SCHEMA_WIRE_VERSION,
      displayName: 'Pack Custom',
      body: [{
        kind: 'input',
        id: 'level',
        type: { kind: 'concrete', types: ['pack.level'] },
        required: false,
        default: { amount: 3 },
        widget,
      }],
    },
  },
})

describe('pack-declared custom widget descriptors', () => {
  it('preserves the custom type and JSON parameters for widgetKind lookup', () => {
    const result = parseDinksterNodes(catalog({
      type: 'pack.level-dial',
      minimum: 1,
      labels: ['quiet', 'loud'],
      appearance: { color: 'blue' },
    }))

    expect(result.diagnostics).toEqual([])
    expect(inputsOf(result.schemas.get('pack.custom')!)[0]!.widget).toEqual({
      widgetType: 'pack.level-dial',
      options: {
        minimum: 1,
        labels: ['quiet', 'loud'],
        appearance: { color: 'blue' },
      },
      default: { amount: 3 },
    })
  })

})
