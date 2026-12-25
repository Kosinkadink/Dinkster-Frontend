import { describe, expect, it } from 'vitest'
import { asNodeId, type NodeSchema, type WidgetKind, type WidgetView } from '@dinkster/core'
import { defaultTokens, layoutNode } from '@dinkster/canvas'
import { createWidgetRegistry } from '@dinkster/widgets'
import { canvasMeasures } from '../src/canvas-measures.js'

describe('file picker rows', () => {
  it('gives a pack view the host does not know the file picker once the view declares it', () => {
    const kind: WidgetKind = {
      type: 'pack.clip', valueSchema: { version: 1, validate: (value): value is null => value === null },
      defaultValue: () => null, validate: () => [], defaultView: () => 'pack.clip',
    }
    const view: WidgetView = {
      id: 'pack.clip', kind: 'pack.clip', isCompatible: () => true, measure: () => ({ rows: 1 }), drawCompact: () => {},
    }
    const schema = {
      type: 'pack.load_clip', displayName: 'Load Clip', category: 'pack',
      body: [{ kind: 'input', id: 'clip', type: { kind: 'concrete', name: 'ASSET' }, optional: false,
        widget: { widgetType: 'pack.clip', options: { accept: ['video/*'] } } }],
    } as unknown as NodeSchema
    const rowOf = (declared: WidgetView) => {
      const registry = createWidgetRegistry()
      registry.registerKind(kind)
      registry.registerView(declared)
      const { widgetMeasure } = canvasMeasures(() => registry)
      const layout = layoutNode(schema, { id: asNodeId('n1'), type: schema.type, values: {} } as never, defaultTokens,
        (text) => text.length * 6, widgetMeasure)
      return layout.rows.find((row) => row.kind === 'widget')
    }
    expect(rowOf(view)).toMatchObject({ kind: 'widget', viewId: 'pack.clip' })
    expect(rowOf(view)).not.toHaveProperty('filePicker')
    expect(rowOf({ ...view, filePicker: true })).toMatchObject({ kind: 'widget', viewId: 'pack.clip', filePicker: true })
  })
})
