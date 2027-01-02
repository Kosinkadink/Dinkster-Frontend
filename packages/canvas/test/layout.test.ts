/**
 * Row-model layout tests. These pin the architecture's committed layout
 * rules: paired input/output lines, widgets own full rows, overflow outputs
 * get dedicated rows, auto-size is a pure function of the row stack.
 */
import { describe, expect, it } from 'vitest'
import type { ButtonSpec, InputSpec, NodeData, NodeSchema, NoteSpec, OutputSpec, WidgetSpec } from '@dinkster/core'
import { asNodeId, elaborateInterface, EMPTY_CONNECTIVITY, registerCatalog, builtInWidgetLooks } from '@dinkster/core'
import { connectedPortKey, layoutNode, rowSideEdges, TITLE_START, projectNodeLayoutHeight, projectNodeLayoutWidth, projectPictureHeight, projectTextBoxLines, withCompactPreviewRegion, withPreviewRegion, withTextOutputRegion, type TextMeasurer, type WidgetMeasure } from '../src/layout.js'
import { canvasPaintTokens, defaultTokens } from '../src/tokens.js'
import english from '../../app/src/locales/en.json'

registerCatalog('en', english)

const measure: TextMeasurer = (text) => text.length * 6
const widgetMeasure: WidgetMeasure = Object.assign((spec: WidgetSpec) =>
  spec.options['multiline'] === true
    ? { viewId: 'core.text', rows: 2 }
    : { viewId: spec.widgetType === 'STRING' ? 'core.line' : 'core.number', rows: 1 }, { representations: builtInWidgetLooks })

const input = (id: string, over: Partial<InputSpec> = {}): InputSpec => ({
  kind: 'input',
  id,
  type: { kind: 'concrete', name: 'IMAGE' },
  optional: false,
  ...over,
})
const widget = (id: string, over: Partial<InputSpec> = {}): InputSpec =>
  input(id, { type: { kind: 'concrete', name: 'INT' }, widget: { widgetType: 'INT', options: {} }, ...over })
const output = (id: string, over: Partial<OutputSpec> = {}): OutputSpec => ({
  kind: 'output', id, type: { kind: 'concrete', name: 'IMAGE' }, ...over,
})

const schemaOf = (items: NodeSchema['body'], displayName = 'Test'): NodeSchema => ({
  type: 'Test',
  displayName,
  category: 'test',
  source: 'v3',
  body: items,
  isOutputNode: false,
})
const nodeData: NodeData = { id: asNodeId('n0'), type: 'Test', values: {} }

const doLayout = (items: NodeSchema['body'], displayName?: string) =>
  layoutNode(schemaOf(items, displayName), nodeData, defaultTokens, measure, widgetMeasure)

describe('pairing', () => {
  it('shows a picture chain with one wired side, but hides fully wired and typed chains', () => {
    for (const behavior of ['follow_picture', 'keep_ratio', 'share_number'] as const) {
      const fields = ['wide', 'tall'].map(id => widget(id, { widget: { widgetType: 'INT', default: 512,
        options: { special: [{ value: 0, label: 'auto' }] }, chain: { members: ['wide', 'tall'], behavior } } }))
      for (const wired of [['wide'], ['tall'], ['wide', 'tall']]) {
        for (const value of [0, 333]) {
          const unwired = wired[0] === 'wide' ? 'tall' : 'wide'
          const layout = layoutNode(schemaOf(fields), { ...nodeData, values: { wide: 0, tall: 0, [unwired]: value } },
            defaultTokens, measure, widgetMeasure, { connectedPorts: new Set(wired.map(id => `in:${id}`)) })
          const chain = layout.rows.find(row => row.kind === 'widget' && row.shapeChain !== undefined)
          if (behavior === 'follow_picture' && wired.length === 1) {
            expect(chain?.kind === 'widget' && chain.shapeChain).toEqual({ peer: 'tall', unwired, closed: value === 0 })
          } else expect(chain).toBeUndefined()
        }
      }
    }
  })

  it('reserves chain space only on the last field of wholly tied rows', () => {
    const ids = ['left', 'top', 'right', 'bottom']
    const fields = ids.map(id => widget(id, { widget: { widgetType: 'INT', options: {},
      chain: { members: ids, behavior: 'share_number' } } }))
    const paired = (fields: InputSpec[]): NodeSchema['body'] => [
      { kind: 'row', rows: fields.slice(0, 2) }, { kind: 'row', rows: fields.slice(2) },
    ]
    const plain = doLayout(paired(ids.map(id => widget(id))))
    const tied = doLayout(paired(fields))
    expect([tied.minWidth, tied.minHeight, tied.width, tied.height]).toEqual([plain.minWidth, plain.minHeight, plain.width, plain.height])
    const before = plain.rows.filter(row => row.kind === 'widget')
    const after = tied.rows.filter(row => row.kind === 'widget')
    expect(after.map(row => [row.y, row.inset])).toEqual(before.map(row => [row.y, row.inset]))
    for (const [index, row] of after.entries()) {
      expect(row.width).toBe(before[index]!.width! - (index % 2 ? canvasPaintTokens.widget.opener.trailingReserve : 0))
    }
    expect(after.filter(row => row.shapeChain !== undefined)).toHaveLength(1)
    const incomplete = doLayout([{ kind: 'row', rows: [fields[0]!, widget('untied')] }, ...fields.slice(1)])
    expect(incomplete.rows.some(row => row.kind === 'widget' && row.shapeChain !== undefined)).toBe(false)
  })

  it('keeps live resized boxes, editors and shared fields identical to the released layout', () => {
    const curve = widget('curve', { widget: { widgetType: 'CURVE', options: {} } })
    const fields = [widget('short'), widget('longer')]
    const schemas = [
      schemaOf([{
        kind: 'group', id: 'curves', displayName: 'Curves', member: [curve],
        keys: { kind: 'numbered', prefix: '', start: 1, pad: 0 }, grows: 'button', minMembers: 2, maxMembers: 4,
      }, output('text')]),
      schemaOf([{ kind: 'row', rows: fields }]),
      schemaOf([{ kind: 'row', rows: [fields[0]!, { kind: 'button', id: 'run', label: 'Run', icon: 'play', steps: [] }, fields[1]!] }]),
    ]
    const wm: WidgetMeasure = Object.assign((spec: WidgetSpec) => spec.widgetType === 'CURVE' ? { viewId: 'core.curve', rows: 2 } : widgetMeasure(spec), { representations: builtInWidgetLooks })
    for (const schema of schemas) {
      for (const folded of [true, false]) {
        const options = { editorUnfolded: { 'curves.1.curve': true }, lineFolds: { short: folded } }
        const initial = layoutNode(schema, nodeData, defaultTokens, measure, wm, { ...options, size: { width: 850, height: 0 } })
        for (const width of [610, 980]) {
          const live = projectNodeLayoutWidth(initial, width)
          const released = layoutNode(schema, nodeData, defaultTokens, measure, wm, { ...options, size: { width, height: 0 } })
          expect(live.width).toBe(released.width)
          expect(live.boxes).toEqual(released.boxes)
          expect(live.rows).toEqual(released.rows)
          expect(live.pins).toEqual(released.pins)
          const preview = projectNodeLayoutWidth(withPreviewRegion(initial, defaultTokens), width)
          expect(preview.preview).toEqual(withPreviewRegion(released, defaultTokens).preview)
        }
      }
    }
  })

  it('carries resolved field access without changing row geometry or pins', () => {
    const plain = [widget('radius'), widget('mix')]
    const blocked = [widget('radius', { readOnly: true }), widget('mix', { disabled: true, disabledReason: 'Preset controls mix' })]
    const before = doLayout(plain)
    const after = doLayout(blocked)
    expect(after.rows[0]).toMatchObject({ kind: 'widget', inputId: 'radius', readOnly: true })
    expect(after.rows[1]).toMatchObject({ kind: 'widget', inputId: 'mix', disabled: true, disabledReason: 'Preset controls mix' })
    expect(after.pins).toEqual(before.pins)
    expect(after.rows.map((row) => [row.y, row.height])).toEqual(before.rows.map((row) => [row.y, row.height]))
    expect(after.height).toBe(before.height)
  })

  it('keeps a three-field line as tall as its tallest field with wired pins clustered at its ends', () => {
    for (const middle of [widget('middle'), widget('middle', { widget: { widgetType: 'STRING', options: { multiline: true } } })]) {
      const layout = layoutNode(schemaOf([
        { kind: 'row', rows: [widget('first'), middle, widget('last')] },
        widget('after'), output('first'),
      ]), nodeData, defaultTokens, measure, widgetMeasure, {
        connectedPorts: new Set(['in:first', 'in:last', 'tap:middle']),
      })
      const height = doLayout([middle]).rows[0]!.height
      const [first, second, last, after] = layout.rows
      expect([first, second, last].map((row) => [row!.y, row!.height])).toEqual([
        [first!.y, defaultTokens.rowHeight], [first!.y, height], [first!.y, defaultTokens.rowHeight],
      ])
      expect(after!.y).toBe(first!.y + height)
      const center = first!.y + defaultTokens.rowHeight / 2
      expect(layout.pins.filter((pin) => pin.pressed).map((pin) => [pin.direction, pin.portId, pin.y])).toEqual([
        ['in', 'first', center - 3.5], ['in', 'last', center + 3.5], ['out', 'middle', center],
      ])
      expect(layout.pins.find((pin) => pin.portId === 'first' && pin.direction === 'out' && !pin.widgetTap)!.y)
        .toBeGreaterThan(after!.y)
      if (middle.widget?.options['multiline'] === true) {
        for (const projected of [projectNodeLayoutHeight(layout, layout.height + 61, defaultTokens), projectTextBoxLines(layout, 'middle', 5, defaultTokens)]) {
          expect(projected.rows[0]).toMatchObject({ y: first!.y, height: defaultTokens.rowHeight })
          expect(projected.rows[2]).toMatchObject({ y: first!.y, height: defaultTokens.rowHeight })
          expect(projected.rows[3]!.y).toBe(projected.rows[1]!.y + projected.rows[1]!.height)
          expect(projected.pins.filter((pin) => pin.pressed)).toEqual(layout.pins.filter((pin) => pin.pressed))
        }
      }
    }
  })

  it('keeps short controls and each text box at their own heights inside a shared boxed line', () => {
    const text = (id: string) => widget(id, { widget: { widgetType: 'STRING', options: { multiline: true } } })
    const schema = schemaOf([
      { kind: 'section', id: 'fields', displayName: 'Fields', rows: [{ kind: 'row', rows: [
        widget('number'),
        widget('toggle', { widget: { widgetType: 'BOOLEAN', options: {} } }),
        widget('choice', { widget: { widgetType: 'COMBO', options: { values: ['a', 'b'] } } }),
        widget('line', { widget: { widgetType: 'STRING', options: {} } }),
        text('shorter'), text('taller'),
        { kind: 'button', id: 'run', label: 'Run', steps: [] },
      ] }] },
      input('after'),
    ])
    const options = { textBoxLines: { shorter: 3, taller: 5 } }
    const layout = layoutNode(schema, nodeData, defaultTokens, measure, widgetMeasure, options)
    const controls = layout.rows.filter((row) => row.kind === 'widget' || row.kind === 'button')
    const boxHeight = (lines: number) => defaultTokens.rowGeometry.fieldInsetY * 2 + defaultTokens.multilineText.labelHeight +
      lines * defaultTokens.multilineText.lineHeight + 2 * defaultTokens.multilineText.padding
    expect(controls.map((row) => [row.y, row.height])).toEqual([
      ...Array.from({ length: 4 }, () => [controls[0]!.y, defaultTokens.rowHeight]),
      [controls[0]!.y, boxHeight(3)], [controls[0]!.y, boxHeight(5)], [controls[0]!.y, defaultTokens.rowHeight],
    ])
    const grown = layoutNode(schema, nodeData, defaultTokens, measure, widgetMeasure, {
      ...options, size: { width: layout.width, height: layout.height + 61 },
    })
    const projected = projectNodeLayoutHeight(layout, grown.height, defaultTokens)
    expect(projected.rows).toEqual(grown.rows)
    expect(projected.boxes).toEqual(grown.boxes)
    expect(projectNodeLayoutHeight(projected, layout.height, defaultTokens).rows).toEqual(layout.rows)
    const resized = projectTextBoxLines(layout, 'taller', 7, defaultTokens)
    const committed = layoutNode(schema, nodeData, defaultTokens, measure, widgetMeasure, {
      textBoxLines: { shorter: 3, taller: 7 },
    })
    expect(resized.rows).toEqual(committed.rows)
    expect(resized.boxes).toEqual(committed.boxes)
  })

  it('places an appended adjacent widget after its sibling without changing schema or value order', () => {
    const items = [widget('prefix'), widget('quality'), widget('mount', { adjacentTo: 'prefix' }), widget('tail')]
    const before = JSON.stringify(items)
    const layout = layoutNode(schemaOf(items), nodeData, defaultTokens, measure, widgetMeasure, {
      connectedPorts: new Set(['in:prefix', 'in:mount']),
    })
    expect(layout.rows.filter((row) => row.kind === 'widget').map((row) => row.inputId)).toEqual(['prefix', 'mount', 'quality', 'tail'])
    expect(JSON.stringify(items)).toBe(before)
    expect(layout.pins.filter((pin) => pin.direction === 'in').map((pin) => pin.portId).sort()).toEqual(['mount', 'prefix', 'quality', 'tail'])
    const [prefix, mount, quality] = layout.rows
    expect(mount!.y).toBe(prefix!.y)
    expect(quality!.y).toBe(prefix!.y + prefix!.height)
    for (const projected of [layout, withPreviewRegion(layout, defaultTokens), withCompactPreviewRegion(layout, defaultTokens), withTextOutputRegion(layout, defaultTokens)]) {
      expect(projected.rows[1]!.y).toBe(projected.rows[0]!.y)
      const inputs = projected.pins.filter((pin) => pin.direction === 'in' && pin.pressed)
      expect(inputs[1]!.y - inputs[0]!.y).toBe(7)
      expect(inputs[1]!.y).toBeLessThan(projected.rows[0]!.y + projected.rows[0]!.height)
    }
  })

  describe('a line of fields', () => {
    const line: NodeSchema['body'] = [
      { kind: 'row', rows: [widget('on'), widget('name'), widget('strength')] },
      widget('after'),
    ]
    const lay = (opts: Parameters<typeof layoutNode>[5] = {}) =>
      layoutNode(schemaOf(line), nodeData, defaultTokens, measure, widgetMeasure, opts)
    const wired = { connectedPorts: new Set(['in:on', 'in:strength', 'tap:name']) }

    it('starts folded: one row, and a pin only for each wired field, gathered at the middle of each end', () => {
      const l = lay(wired)
      const [on, name, strength, after] = l.rows
      expect([name!.y, strength!.y]).toEqual([on!.y, on!.y])
      expect(after!.y).toBe(on!.y + on!.height)
      const center = on!.y + defaultTokens.rowHeight / 2
      const pitch = canvasPaintTokens.node.box.clusterPitch
      const own = l.pins.filter((pin) => pin.portId !== 'after' && !pin.lineHidden).map((pin) => [pin.portId, pin.direction, pin.y])
      expect(own).toEqual([
        ['on', 'in', center - pitch.two / 2],
        ['strength', 'in', center + pitch.two / 2],
        ['name', 'out', center],
      ])
      expect(l.lines).toEqual([{
        key: 'on', folded: true, first: 0, last: 2,
        fields: ['on', 'name', 'strength'].map((id) => ({ portId: id, label: id, type: { kind: 'concrete', name: 'INT' } })),
      }])
    })

    it('unfolds by its first field into one row per field beside a rail, each with its ordinary pins', () => {
      const l = lay({ ...wired, lineFolds: { on: false } })
      const [on, name, strength, after] = l.rows
      expect([name!.y, strength!.y, after!.y]).toEqual([on!.y + on!.height, name!.y + name!.height, strength!.y + strength!.height])
      const pinOf = (id: string, direction: 'in' | 'out') =>
        l.pins.find((pin) => pin.portId === id && pin.direction === direction)!.y
      expect(pinOf('strength', 'in')).toBe(strength!.y + defaultTokens.rowHeight / 2)
      expect(pinOf('name', 'in')).toBe(name!.y + defaultTokens.rowHeight / 2)
      const railReserve = canvasPaintTokens.node.line.railReserve
      const insetOf = (row: (typeof l.rows)[number] | undefined) => (row as { inset: number }).inset
      expect(insetOf(on)).toBe(insetOf(after) + railReserve)
      const rightOf = (row: (typeof l.rows)[number] | undefined) =>
        insetOf(row) + ((row as { width?: number }).width ?? l.width - insetOf(row) * 2)
      expect(rightOf(on)).toBe(rightOf(after))
      expect(l.lines).toMatchObject([{ key: 'on', folded: false, first: 0, last: 2, railInset: insetOf(after) - canvasPaintTokens.node.line.railOverhang }])
      // Unwired, the line is still folded: wiring changes pins, never the fold.
      expect(lay().lines![0]!.folded).toBe(true)
    })
  })

  it('keeps a same-id real output separate from the adjacent widget value output', () => {
    const layout = layoutNode(schemaOf([widget('prefix'), widget('mount', { adjacentTo: 'prefix' }), output('prefix')]), nodeData, defaultTokens, measure, widgetMeasure, {
      connectedPorts: new Set(['out:prefix']),
    })
    const realOutput = layout.pins.find((pin) => pin.portId === 'prefix' && pin.direction === 'out' && !pin.widgetTap)!
    const valueOutput = layout.pins.find((pin) => pin.portId === 'prefix' && pin.widgetTap)!
    expect(realOutput.y).toBeGreaterThan(valueOutput.y)
  })

  it('keeps adjacency inside each chosen option and group member', () => {
    const siblings: NodeSchema['body'] = [{ kind: 'row', rows: [widget('prefix'), widget('mount')] }, widget('quality')]
    const combo: NodeSchema['body'][number] = {
      kind: 'choice', id: 'mode', required: true, shared: [], options: [{ key: 'save', rows: siblings }],
    }
    const family: NodeSchema['body'][number] = {
      kind: 'group', id: 'files', member: [combo],
      keys: { kind: 'numbered', prefix: 'file', start: 0, pad: 0 }, grows: 'link', minMembers: 1, maxMembers: 2,
    }
    for (const [items, node, prefixes] of [
      [[combo], nodeData, ['mode']],
      [
        [family],
        { ...nodeData, values: { 'files.file0.mode.prefix': 'first', 'files.file1.mode.prefix': 'second' }, dynamic: { files: { members: ['file0', 'file1'], seq: 2 } } },
        ['files.file0.mode', 'files.file1.mode'],
      ],
    ] as const) {
      const schema = schemaOf(items)
      const before = JSON.stringify({ schema, node })
      const elaborated = elaborateInterface(schema, node)
      const layout = layoutNode(schema, node, defaultTokens, measure, widgetMeasure)
      const widgets = layout.rows.filter((row) => row.kind === 'widget')
      for (const prefix of prefixes) {
        const rows = widgets.filter((row) => row.inputId?.startsWith(`${prefix}.`))
        expect(rows.map((row) => row.inputId)).toEqual([`${prefix}.prefix`, `${prefix}.mount`, `${prefix}.quality`])
        expect(rows[1]!.y).toBe(rows[0]!.y)
        expect(rows[2]!.y).toBe(rows[0]!.y + rows[0]!.height)
        expect(elaborated.items.filter((item) => item.kind === 'input' && item.spec.id.startsWith(`${prefix}.`)).map((item) => item.kind === 'input' && item.spec.id)).toEqual([`${prefix}.prefix`, `${prefix}.mount`, `${prefix}.quality`])
      }
      expect(JSON.stringify({ schema, node })).toBe(before)
    }
  })

  it('draws notes and buttons as rows, inside a Row on its line, and only under the chosen option', () => {
    const note = (id: string, text: NoteSpec['text'], unknown?: string): NoteSpec =>
      ({ kind: 'note', id, text, ...(unknown !== undefined ? { unknown } : {}) })
    const button = (id: string, label: string): ButtonSpec => ({ kind: 'button', id, label, steps: [] })
    const mode: NodeSchema['body'][number] = {
      kind: 'choice', id: 'mode', required: true, shared: [],
      options: [{ key: 'a', rows: [note('shown', 'under a')] }, { key: 'b', rows: [note('hidden', 'under b'), button('go', 'Go')] }],
    }
    const layout = layoutNode(schemaOf([
      note('intro', 'Plain text'),
      { kind: 'row', rows: [widget('w'), note('size', { formula: 'w * 2' }, 'pending'), button('swap', 'Swap')] },
      widget('after'),
      mode,
    ]), nodeData, defaultTokens, measure, widgetMeasure, { connectedPorts: new Set(['in:w']) })
    const kinds = layout.rows.map((row) => row.kind === 'note' ? `note:${row.noteId}:${row.text}${row.unknown ? ':unknown' : ''}`
      : row.kind === 'button' ? `button:${row.buttonId}:${row.label}`
        : row.kind === 'widget' ? `widget:${row.inputId}` : row.kind)
    expect(kinds).toEqual(['note:intro:Plain text', 'widget:w', 'note:size:pending:unknown', 'button:swap:Swap', 'widget:after', 'widget:mode', 'note:mode.shown:under a'])
    const [intro, w, size, swap, after] = layout.rows
    expect(rowSideEdges(layout.rows, w!)).toEqual({ left: true, right: false })
    expect(rowSideEdges(layout.rows, size!)).toEqual({ left: false, right: false })
    expect(rowSideEdges(layout.rows, swap!)).toEqual({ left: false, right: true })
    expect(rowSideEdges(layout.rows, after!)).toEqual({ left: true, right: true })
    if (w?.kind !== 'widget') throw new Error('Expected the first shared cell to be a widget')
    const indented = { ...w, inset: 80 }
    expect(rowSideEdges([indented], indented)).toEqual({ left: true, right: true })
    expect(w!.y).toBe(intro!.y + intro!.height)
    expect(size!.y).toBe(w!.y)
    expect(swap!.y).toBe(w!.y)
    const span = (row: (typeof layout.rows)[number] | undefined) =>
      row !== undefined && 'width' in row ? [row.inset, row.inset + row.width!] : []
    expect(span(w)[1]).toBeLessThanOrEqual(span(size)[0]!)
    expect(span(size)[1]).toBeLessThanOrEqual(span(swap)[0]!)
    expect(after!.y).toBe(w!.y + w!.height)
    // Neither kind is a pin target.
    expect(layout.pins.filter((pin) => pin.direction === 'in').map((pin) => pin.portId).sort()).toEqual(['after', 'w'])
    // The only wired field's socket sits at the middle of the shared line.
    expect(layout.pins.find((pin) => pin.portId === 'w')!.y).toBe(w!.y + w!.height / 2)
    for (const value of [note('intro', { formula: 'missing' }, 'Waiting'), note('intro', ''), note('intro', 'Plain text')]) {
      const changed = doLayout([value, widget('after')])
      const known = doLayout([note('intro', 'Plain text'), widget('after')])
      expect(changed.rows.map((row) => [row.y, row.height])).toEqual(known.rows.map((row) => [row.y, row.height]))
      expect(changed.pins).toEqual(known.pins)
      expect(changed.height).toBe(known.height)
    }
  })

  it('replaces a failed note placeholder but keeps a stale answer above its retry line', () => {
    const schema = schemaOf([
      { kind: 'note', id: 'count', text: { lookup: 'pack.count', args: [] }, unknown: 'Counting...' },
      widget('after'),
    ])
    for (const kept of [false, true]) {
      const elaborated = elaborateInterface(schema, nodeData, EMPTY_CONNECTIVITY, {
        lookupAnswers: () => kept
          ? { state: 'stale', answer: '17 choices', reason: 'failed' }
          : { state: 'unavailable', reason: 'failed' },
      })
      const layout = layoutNode(schema, nodeData, defaultTokens, measure, widgetMeasure, { elaborated })
      const note = layout.rows.find(row => row.kind === 'note')!
      expect(note.kind).toBe('note')
      if (note.kind !== 'note') throw new Error('Expected the lookup note')
      expect(note.lookup?.tone).toBe('warning')
      expect(note.height).toBe(defaultTokens.rowHeight * (kept ? 2 : 1))
      if (kept) expect(note.text).toBe('17 choices')
      expect(layout.rows.find(row => row.kind === 'widget')!.y).toBe(note.y + note.height)
    }
  })

  it('splits a Row of only buttons evenly and keeps an icon button square beside a field', () => {
    const button = (id: string, label: string): ButtonSpec => ({ kind: 'button', id, label, steps: [] })
    const layout = doLayout([{ kind: 'row', rows: [button('a', 'Import a long sheet name'), button('b', 'Go'), button('c', 'Export')] }])
    const widths = layout.rows.map((row) => row.kind === 'button' ? row.width : undefined)
    expect(widths).toHaveLength(3)
    expect(new Set(widths).size).toBe(1)
    // Beside a field, a button with an icon is a square and the field takes the rest of the line.
    for (const field of [widget('rate'), widget('text', { widget: { widgetType: 'STRING', options: { multiline: true } } })]) {
      const beside = doLayout([{ kind: 'row', rows: [field, { ...button('reset', 'Reset'), icon: 'rotate-ccw' }] }])
      const [value, reset] = beside.rows
      expect(reset).toMatchObject({ kind: 'button', y: value!.y, width: reset!.height - defaultTokens.rowGeometry.fieldInsetY * 2 })
      expect(value!.kind === 'widget' && value!.width).toBeGreaterThan(beside.width / 2)
    }
  })

  it('shares mixed cells evenly with one outer inset and 4 px between their faces', () => {
    const layout = layoutNode(schemaOf([{ kind: 'row', rows: [
      widget('short'), { kind: 'button', id: 'apply', label: 'Apply changes', steps: [] }, widget('longer-name'),
    ] }]), nodeData, defaultTokens, measure, widgetMeasure, { size: { width: 817, height: 200 } })
    const cells = layout.rows.filter((row) => row.kind === 'widget' || row.kind === 'button')
    expect(cells).toHaveLength(3)
    expect(cells[0]!.inset).toBe(defaultTokens.rowGeometry.fieldInsetX)
    expect(cells[0]!.width).toBeCloseTo(cells[1]!.width!)
    expect(cells[1]!.width).toBeCloseTo(cells[2]!.width!)
    for (let i = 1; i < cells.length; i++)
      expect(cells[i]!.inset - cells[i - 1]!.inset - cells[i - 1]!.width!).toBeCloseTo(4)
    expect(cells[2]!.inset + cells[2]!.width!).toBeCloseTo(817 - defaultTokens.rowGeometry.fieldInsetX)
    const icon = doLayout([{ kind: 'row', rows: [
      widget('path'), { kind: 'button', id: 'reset', label: 'Reset', icon: 'rotate-ccw', steps: [] },
    ] }]).rows.filter((row) => row.kind === 'widget' || row.kind === 'button')
    expect(icon[1]!.inset - icon[0]!.inset - icon[0]!.width!).toBeCloseTo(4)
    expect(icon[1]!.width).toBe(icon[1]!.height - defaultTokens.rowGeometry.fieldInsetY * 2)
    const member = layoutNode(schemaOf([{
      kind: 'group', id: 'files', reorderable: true, grows: 'button', minMembers: 2,
      keys: { kind: 'numbered', prefix: 'file', start: 0, pad: 0 },
      member: [{ kind: 'row', rows: [widget('path'), widget('quality'), widget('rate')] }],
    }]), { ...nodeData, dynamic: { files: { members: ['file0', 'file1'] } } },
    { ...defaultTokens, memberRemoveCross: true }, measure, widgetMeasure,
    { size: { width: 817, height: 200 } }).rows.filter((row) => row.kind === 'widget').slice(0, 3)
    expect(member.map((row) => row.inputId)).toEqual(['files.file0.path', 'files.file0.quality', 'files.file0.rate'])
    expect(member.map((row) => row.reorder !== undefined)).toEqual([true, false, false])
    expect(member.map((row) => row.crossInset !== undefined)).toEqual([false, false, true])
    for (let i = 1; i < member.length; i++) {
      expect(member[i]!.width).toBeCloseTo(member[0]!.width!)
      expect(member[i]!.inset - member[i - 1]!.inset - member[i - 1]!.width!).toBeCloseTo(4)
    }
  })

  it.each([undefined, 'rotate-ccw'])('puts a member cross only after its trailing button (icon %s)', (icon) => {
    const schema = schemaOf([{
      kind: 'group', id: 'files', grows: 'filled', minMembers: 1, reorderable: true,
      keys: { kind: 'numbered', prefix: 'file', start: 0, pad: 0 },
      member: [{ kind: 'row', rows: [widget('path'), {
        kind: 'button', id: 'reset', label: 'Reset', steps: [], ...(icon === undefined ? {} : { icon }),
      }] }],
    }])
    const layoutWith = (members: string[], width?: number) => layoutNode(schema,
      { ...nodeData, dynamic: { files: { members } } },
      { ...defaultTokens, memberRemoveCross: true }, measure, widgetMeasure,
      width === undefined ? {} : { size: { width, height: 200 } })
    const cells = layoutWith(['file0', 'file1']).rows.filter((row) => row.kind === 'widget' || row.kind === 'button')
    expect(cells.map((row) => row.kind)).toEqual(['widget', 'button', 'widget', 'button'])
    expect(cells.map((row) => row.crossInset !== undefined)).toEqual([false, true, false, true])
    expect(cells[1]).toMatchObject({ remove: { construct: 'files', member: 'file0' } })
    expect(cells[3]).toMatchObject({ remove: { construct: 'files', member: 'file1' } })
    for (const width of [undefined, 817]) {
      const layout = layoutWith(['file0', 'file1'], width)
      const cells = layout.rows.filter((row) => row.kind === 'widget' || row.kind === 'button')
      for (const [index, cell] of cells.entries()) {
        if (cell.kind !== 'button') continue
        const field = cells[index - 1]!
        expect(cell.inset - field.inset - field.width!).toBeCloseTo(4)
        expect(layout.width - cell.crossInset! - canvasPaintTokens.node.box.cross.size - cell.inset - cell.width!).toBeCloseTo(4)
        expect(cell.width).toBeCloseTo(icon === undefined ? field.width! : cell.height - defaultTokens.rowGeometry.fieldInsetY * 2)
        expect(field.kind === 'widget' && field.reorder).toMatchObject({ construct: 'files' })
      }
    }
    const leastLayout = layoutWith(['file0'])
    const least = leastLayout.rows.find((row) => row.kind === 'button')!
    expect(least.remove).toBeUndefined()
    expect(least.kind === 'button' && leastLayout.width - least.crossInset! - canvasPaintTokens.node.box.cross.size - least.inset - least.width!).toBeCloseTo(4)
    const offered = layoutWith([]).rows
    expect(offered.some((row) => row.kind === 'button')).toBe(false)
    expect(offered.find((row) => row.kind === 'widget')).toMatchObject({ crossInset: cells[1]!.crossInset })
    expect(offered.find((row) => row.kind === 'widget')!.remove).toBeUndefined()
  })

  it('outputs pair with connection-input rows top-down', () => {
    const l = doLayout([input('a'), input('b'), output('x'), output('y')])
    expect(l.rows).toHaveLength(2)
    expect(l.rows[0]).toMatchObject({ kind: 'ports', input: { portId: 'a' }, output: { portId: 'x' } })
    expect(l.rows[1]).toMatchObject({ kind: 'ports', input: { portId: 'b' }, output: { portId: 'y' } })
  })

  it('overflow outputs get dedicated rows, never widget rows', () => {
    const l = doLayout([input('a'), widget('w'), output('x'), output('y'), output('z')])
    expect(l.rows).toHaveLength(4)
    expect(l.rows[0]).toMatchObject({ kind: 'ports', input: { portId: 'a' }, output: { portId: 'x' } })
    expect(l.rows[1]).toMatchObject({ kind: 'widget', inputId: 'w' })
    expect(l.rows[2]).toMatchObject({ kind: 'ports', output: { portId: 'y' } })
    expect((l.rows[2] as { input?: unknown }).input).toBeUndefined()
    expect(l.rows[3]).toMatchObject({ kind: 'ports', output: { portId: 'z' } })
  })

  it('a widget row never carries an output even when outputs overflow', () => {
    const l = doLayout([widget('w'), output('x')])
    const widgetRow = l.rows.find((r) => r.kind === 'widget')!
    expect((widgetRow as { output?: unknown }).output).toBeUndefined()
    expect(l.rows.filter((r) => r.kind === 'ports' && r.output)).toHaveLength(1)
  })

  it('forceInput widget inputs are pairable socket rows', () => {
    const l = doLayout([widget('seed', { forceInput: true }), output('x')])
    expect(l.rows).toHaveLength(1)
    expect(l.rows[0]).toMatchObject({ kind: 'ports', input: { portId: 'seed' }, output: { portId: 'x' } })
  })

  it.each([
    ['INT', 'INT'],
    ['FLOAT', 'FLOAT'],
    ['BOOLEAN', 'BOOLEAN'],
  ] as const)('renders forceInput %s group members as socket rows', (widgetType, typeName) => {
    const family: NodeSchema['body'][number] = {
      kind: 'group',
      id: 'values',
      value: input('value', {
        type: { kind: 'concrete', name: typeName },
        widget: { widgetType, options: {} },
        forceInput: true,
      }),
      keys: { kind: 'named', names: ['a', 'b'] },
      grows: 'link',
      minMembers: 2,
    }
    // Member a is stored; member b is offered up to the minimum.
    const layout = layoutNode(
      schemaOf([family, output('x'), output('y')]),
      { ...nodeData, dynamic: { values: { members: ['a'] } } },
      defaultTokens,
      measure,
      widgetMeasure,
    )
    // The members sit in the group's box; the node's own outputs, outside
    // it, take rows of their own after it.
    expect(layout.rows).toHaveLength(5)
    expect(layout.rows[0]).toMatchObject({ kind: 'section', sectionId: 'group:values', box: 'group' })
    expect(layout.rows[1]).toMatchObject({
      kind: 'ports',
      input: { portId: 'values.a', familyMember: true, type: { kind: 'concrete', name: typeName } },
    })
    expect(layout.rows[2]).toMatchObject({
      kind: 'ports',
      input: { portId: 'values.b', familyMember: true, ghost: true, materialize: expect.any(Array) },
    })
    expect(layout.rows.slice(3)).toMatchObject([
      { kind: 'ports', output: { portId: 'x' } },
      { kind: 'ports', output: { portId: 'y' } },
    ])
    expect(layout.rows.some((row) => row.kind === 'widget')).toBe(false)
    expect(layout.pins.filter((pin) => pin.direction === 'in')).toHaveLength(2)
    expect(layout.pins.filter((pin) => pin.direction === 'in').every((pin) => pin.widgetBacked === undefined)).toBe(true)
    expect(layout.pins.filter((pin) => pin.direction === 'in').every((pin) => pin.familyMember === true)).toBe(true)
    expect(layout.pins.some((pin) => pin.widgetTap === true)).toBe(false)
  })

  it.each([true, false])('draws a node\'s extra outputs above an ending box of outputs (closed: %s)', (closed) => {
    const layout = layoutNode(
      schemaOf([
        input('a'),
        { kind: 'section', id: 'settings', displayName: 'Settings', rows: [input('b')] },
        output('image'),
        output('mask'),
        output('normal'),
        { kind: 'section', id: 'more', displayName: 'More outputs', collapsedByDefault: true, rows: [output('extra')] },
      ]),
      nodeData, defaultTokens, measure, widgetMeasure,
      { sectionOverrides: { more: closed } },
    )
    // A box that holds an input stays above them; the one of outputs ends the node.
    expect(layout.rows.map((row) => row.kind === 'ports'
      ? `${row.input?.portId ?? ''}|${row.output?.portId ?? ''}`
      : row.kind === 'section' ? row.sectionId : row.kind)).toEqual([
      'a|image',
      'settings',
      'b|',
      '|mask',
      '|normal',
      'more',
      ...(closed ? [] : ['|extra']),
    ])
  })

  it('ends a reorderable group\'s spare member where the members\' fields end', () => {
    const layout = layoutNode(
      schemaOf([{
        kind: 'group', id: 'colors', displayName: 'Colors', reorderable: true,
        value: widget('color'), keys: { kind: 'numbered', prefix: 'color', start: 0, pad: 0 }, grows: 'filled', minMembers: 1,
      }]),
      // Both members are filled, so the group shows its spare.
      { ...nodeData, values: { 'colors.color0': 1, 'colors.color1': 2 }, dynamic: { colors: { members: ['color0', 'color1'] } } },
      defaultTokens, measure, widgetMeasure,
    )
    const fields = layout.rows.filter((row) => row.kind === 'widget') as Extract<(typeof layout.rows)[number], { kind: 'widget' }>[]
    expect(fields.map((row) => [row.inputId, row.reorder !== undefined])).toEqual([
      ['colors.color0', true], ['colors.color1', true], ['colors.color2', false],
    ])
    expect(new Set(fields.map((row) => `${row.inset} ${row.width}`)).size).toBe(1)
  })

  it('starts a reorderable group\'s spare socket name where the members\' names start', () => {
    const schema = schemaOf([{
      kind: 'group', id: 'images', displayName: 'Images', reorderable: true,
      value: input('image'), keys: { kind: 'numbered', prefix: 'image', start: 0, pad: 0 }, grows: 'link', minMembers: 1,
    }])
    const node = { ...nodeData, dynamic: { images: { members: ['image0', 'image1'] } } }
    // Both members are plugged in, so the group shows its spare.
    const wired = { ...EMPTY_CONNECTIVITY, isInputConnected: (port: string) => port === 'images.image0' || port === 'images.image1' }
    const layout = layoutNode(schema, node, defaultTokens, measure, widgetMeasure, { elaborated: elaborateInterface(schema, node, wired) })
    const sockets = layout.rows.filter((row) => row.kind === 'ports') as Extract<(typeof layout.rows)[number], { kind: 'ports' }>[]
    expect(sockets.map((row) => [row.input?.portId, row.reorder !== undefined])).toEqual([
      ['images.image0', true], ['images.image1', true], ['images.image2', false],
    ])
    expect(new Set(sockets.map((row) => row.nameInset)).size).toBe(1)
    // The grip stands between the pin on the node's edge and the name.
    const grip = sockets[0]!.reorder!
    expect(grip.gripX + canvasPaintTokens.node.box.gripWidth / 2).toBeLessThan(defaultTokens.rowGeometry.portLabelInset + sockets[0]!.nameInset!)
  })

  it('keeps force-input widgets of a chosen option as socket rows', () => {
    const mode: NodeSchema['body'][number] = {
      kind: 'choice',
      id: 'mode',
      required: true,
      shared: [],
      options: [{
        key: 'active',
        rows: [input('value', {
          type: { kind: 'concrete', name: 'INT' },
          widget: { widgetType: 'INT', options: {} },
          forceInput: true,
        })],
      }],
    }
    const layout = doLayout([mode])
    expect(layout.rows.filter((row) => row.kind === 'widget').map((row) => row.inputId)).toEqual(['mode'])
    expect(layout.rows.find((row) => row.kind === 'ports'))
      .toMatchObject({ input: { portId: 'mode.value' } })
  })

})

describe('declared order', () => {
  it('keeps unconditional outputs outside a choice without separating its dropdown from its outputs', () => {
    for (const selected of ['list', 'batch']) for (const folded of [true, false]) for (const withField of [false, true]) for (const tail of [false, true]) {
      const layout = layoutNode(schemaOf([
        { kind: 'section', id: 'folder', displayName: 'Folder', collapsedByDefault: true, rows: [widget('sort')] },
        { kind: 'choice', id: 'mode', required: true, shared: [], options: ['list', 'batch'].map(key => ({
          key, rows: [...(withField ? [widget('amount')] : []), output('images'), output('masks')],
        })) },
        ...(tail ? [widget('tail')] : []),
        output('file_names'),
      ]), { ...nodeData, dynamic: { mode: { selected } } }, defaultTokens, measure, widgetMeasure,
      { sectionOverrides: { folder: folded } })
      const selector = layout.rows.find(row => row.kind === 'widget' && row.inputId === 'mode')!
      const choice = layout.boxes!.find(box => box.kind === 'option')!
      const images = layout.pins.find(pin => pin.direction === 'out' && pin.portId === 'mode.images')!
      const masks = layout.pins.find(pin => pin.direction === 'out' && pin.portId === 'mode.masks')!
      const names = layout.pins.find(pin => pin.portId === 'file_names')!
      expect(choice.y).toBeLessThan(selector.y + selector.height)
      expect(choice.y + choice.height).toBeGreaterThan(masks.y)
      expect(images.y).toBeGreaterThan(choice.y)
      expect(names.y < choice.y || names.y > choice.y + choice.height).toBe(true)
      expect(layout.rows.slice(layout.rows.indexOf(selector) + 1, choice.last + 1).some(row =>
        row.kind === 'ports' && row.output?.portId === 'file_names')).toBe(false)
      if (tail) expect(choice.y + choice.height).toBeLessThan(layout.rows.find(row => row.kind === 'widget' && row.inputId === 'tail')!.y)
    }
  })

  it('interface order is preserved: widgets may precede inputs', () => {
    const l = doLayout([widget('w1'), input('a'), widget('w2')])
    expect(l.rows.map((r) => (r.kind === 'widget' ? r.inputId : (r as { input?: { portId: string } }).input?.portId))).toEqual([
      'w1',
      'a',
      'w2',
    ])
  })
})

describe('wire-17 widget representations', () => {
  const represented = widget('text', {
    type: { kind: 'concrete', name: 'STRING' },
    widget: {
      widgetType: 'STRING',
      options: { multiline: true },
      representations: {
        default: 'multiline',
        userSwitchable: true,
        representations: [
          { id: 'single-line', displayName: 'Single line', widget: { widgetType: 'STRING', options: { multiline: false } } },
          { id: 'multiline', displayName: 'Multiline', widget: { widgetType: 'STRING', options: { multiline: true } } },
        ],
      },
    },
  })

  const rowWith = (selection?: string) => layoutNode(
    schemaOf([represented]),
    { ...nodeData, values: { text: 'unchanged' } },
    defaultTokens,
    measure,
    widgetMeasure,
    selection === undefined ? {} : { widgetRepresentations: { text: selection } },
  ).rows[0]!

  it('uses the schema default, applies a stored choice, and safely falls back from a stale choice', () => {
    expect(rowWith()).toMatchObject({
      kind: 'widget', representationId: 'multiline', viewId: 'core.text', rows: 2,
      spec: { options: { multiline: true } },
    })
    expect(rowWith('single-line')).toMatchObject({
      kind: 'widget', representationId: 'single-line', viewId: 'core.line', rows: 1,
      spec: { options: { multiline: false } },
    })
    expect(rowWith('temporarily-missing')).toMatchObject({
      kind: 'widget', representationId: 'multiline', viewId: 'core.text', rows: 2,
    })
  })

  it('treats an ordinary string multiline hint as its switchable default', () => {
    const ordinary = widget('text', {
      type: { kind: 'concrete', name: 'STRING' },
      widget: { widgetType: 'STRING', options: { multiline: true } },
    })
    const layout = (selection?: string) => layoutNode(
      schemaOf([ordinary]),
      { ...nodeData, values: { text: 'same value' } },
      defaultTokens,
      measure,
      widgetMeasure,
      selection === undefined ? {} : { widgetRepresentations: { text: selection } },
    ).rows[0]
    expect(layout()).toMatchObject({
      kind: 'widget', representationId: 'multiline', viewId: 'core.text', rows: 2,
    })
    expect(layout('single-line')).toMatchObject({
      kind: 'widget', representationId: 'single-line', viewId: 'core.line', rows: 1,
    })
  })

  it('resolves registered kind choices while keeping an explicit schema set authoritative', () => {
    const declaration = widget('tint', {
      widget: { widgetType: 'pack.tint', options: {} },
    })
    const registered: WidgetMeasure = Object.assign(
      (spec: import('@dinkster/core').WidgetSpec) => ({ viewId: String(spec.options['display']), rows: 1 }),
      { representations: () => ({
        default: 'color', userSwitchable: true,
        representations: [
          { id: 'color', displayName: 'Color', widget: { widgetType: 'pack.tint', options: { display: 'color' } } },
          { id: 'number', displayName: 'Number', widget: { widgetType: 'pack.tint', options: { display: 'number' } } },
        ],
      }) },
    )
    const layout = (item = declaration, selected = 'number') => layoutNode(
      schemaOf([item]), { ...nodeData, values: { tint: 0x3366cc } }, defaultTokens, measure, registered,
      { widgetRepresentations: { tint: selected } },
    ).rows[0]
    expect(layout()).toMatchObject({ kind: 'widget', representationId: 'number', viewId: 'number' })
    expect(layout(declaration, 'removed')).toMatchObject({ kind: 'widget', representationId: 'color', viewId: 'color' })
    expect(layout({ ...declaration, widget: {
      ...declaration.widget!,
      representations: { default: 'locked', userSwitchable: false, representations: [
        { id: 'locked', displayName: 'Locked', widget: { widgetType: 'pack.tint', options: { display: 'locked' } } },
      ] },
    } })).toMatchObject({ kind: 'widget', representationId: 'locked', viewId: 'locked' })
  })

})

describe('Switch branch display', () => {
  const pick = input('switch', { type: { kind: 'union', names: ['INT', 'BOOLEAN'] }, optional: true })
  const branches = (value: InputSpec, names: readonly string[]): NodeSchema['body'][number] => ({
    kind: 'group', id: 'branch', value, keys: { kind: 'named', names: [...names] }, grows: 'link', minMembers: 1,
  })
  const selectorSchema = (): NodeSchema => ({
    ...schemaOf([pick, branches(input('value', { optional: true, lazy: true }), ['a', 'b', 'c']), output('result')]),
    selector: { input: 'switch', group: 'branch' },
  })
  const branchState = (values: NodeData['values'], connectedPorts?: ReadonlySet<string>) => {
    const rows = layoutNode(
      selectorSchema(),
      { ...nodeData, values, dynamic: { branch: { members: ['c', 'a', 'b'] } } },
      defaultTokens,
      measure,
      widgetMeasure,
      connectedPorts === undefined ? {} : { connectedPorts },
    ).rows
    return Object.fromEntries(rows.flatMap((row) =>
      row.kind === 'ports' && row.input?.portId.startsWith('branch.')
        ? [[row.input.portId, row.input.inactive === true ? 'dimmed' : row.input.picked === true ? 'picked' : 'plain']]
        : [],
    ))
  }

  it('marks the branch the stored pick names and dims none', () => {
    const only = (live: string) => Object.fromEntries(['a', 'b', 'c'].map((key) => [`branch.${key}`, key === live ? 'picked' : 'plain']))
    const none = { 'branch.a': 'plain', 'branch.b': 'plain', 'branch.c': 'plain' }
    expect(branchState({ switch: 'a' })).toEqual(only('a'))
    expect(branchState({ switch: 2 })).toEqual(only('b'))
    expect(branchState({ switch: 'gone' })).toEqual(only('c'))
    expect(branchState({})).toEqual(only('c'))
    expect(branchState({ switch: 3 })).toEqual(none)
    expect(branchState({ switch: true })).toEqual(none)
    expect(branchState({ switch: 'a' }, new Set([connectedPortKey('in', 'switch')]))).toEqual(none)
  })
})

describe('after-generate controller rows', () => {
  it('marks only controller-enabled widget rows and derives the unstored randomize default', () => {
    const controlled = widget('seed', {
      widget: { widgetType: 'INT', options: {}, default: 0, controller: 'after_generate' },
    })
    const rows = doLayout([controlled, widget('plain')]).rows
    expect(rows[0]).toMatchObject({ kind: 'widget', inputId: 'seed', controllerMode: 'randomize' })
    expect(rows[1]).toMatchObject({ kind: 'widget', inputId: 'plain' })
    expect(rows[1]).not.toHaveProperty('controllerMode')
  })

  it('lays out the stored controller mode on the widget row', () => {
    const controlled = widget('seed', {
      widget: { widgetType: 'INT', options: {}, default: 0, controller: 'after_generate' },
    })
    const layout = layoutNode(
      schemaOf([controlled]),
      { ...nodeData, controllers: { seed: 'increment' } },
      defaultTokens,
      measure,
      widgetMeasure,
    )
    expect(layout.rows[0]).toMatchObject({ kind: 'widget', controllerMode: 'increment', height: defaultTokens.rowHeight })
  })

  it('seeds the unstored mode from the schema controllerInitial (wire v11); stored state still wins', () => {
    const controlled = widget('seed', {
      widget: { widgetType: 'INT', options: {}, default: 0, controller: 'after_generate', controllerInitial: 'fixed' },
    })
    const unstored = doLayout([controlled]).rows
    expect(unstored[0]).toMatchObject({ kind: 'widget', inputId: 'seed', controllerMode: 'fixed' })
    const stored = layoutNode(
      schemaOf([controlled]),
      { ...nodeData, controllers: { seed: 'increment' } },
      defaultTokens,
      measure,
      widgetMeasure,
    )
    expect(stored.rows[0]).toMatchObject({ kind: 'widget', controllerMode: 'increment' })
  })

  it('omits the controller chip metadata when the feature is disabled', () => {
    const controlled = widget('seed', {
      widget: { widgetType: 'INT', options: {}, default: 0, controller: 'after_generate' },
    })
    const layout = layoutNode(schemaOf([controlled]), nodeData, defaultTokens, measure, widgetMeasure, { seedControllerEnabled: false })
    expect(layout.rows[0]).not.toHaveProperty('controllerMode')
  })

  it('reuses controller chip metadata for a remote COMBO after-refresh slot', () => {
    const combo = widget('model', {
      type: { kind: 'concrete', name: 'COMBO' },
      widget: {
        widgetType: 'COMBO', options: {}, default: 'a', controller: 'after_refresh',
        remote: { route: '/models', refreshButton: true, controlAfterRefresh: 'first' },
      },
    })
    expect(doLayout([combo]).rows[0]).toMatchObject({
      kind: 'widget', inputId: 'model', controllerMode: 'randomize',
      spec: { widgetType: 'COMBO', controller: 'after_refresh' },
    })
  })
})

describe('sizing', () => {
  it('multiline widgets consume more rows -> taller node', () => {
    const single = doLayout([widget('s', { widget: { widgetType: 'STRING', options: {} } })])
    const multi = doLayout([widget('s', { widget: { widgetType: 'STRING', options: { multiline: true } } })])
    expect(multi.height - single.height).toBe(
      defaultTokens.rowGeometry.fieldInsetY * 2 + defaultTokens.multilineText.labelHeight - defaultTokens.rowHeight +
      2 * defaultTokens.multilineText.lineHeight + 2 * defaultTokens.multilineText.padding,
    )
  })

  it('keeps 6 px clear above the first and below the last thing seen, a field edge or pin text', () => {
    // A field's box starts at its edge; a pin's 16 px line of text is centered in its row.
    // The node's 1 px border is drawn inside its box, so the bottom edge's clear space ends one pixel up.
    const border = 1
    const fieldTop = (row: { y: number }) => row.y + defaultTokens.rowGeometry.fieldInsetY
    const fieldBottom = (row: { y: number; height: number }) => row.y + row.height - defaultTokens.rowGeometry.fieldInsetY
    const textTop = (row: { y: number; height: number }) => row.y + row.height / 2 - 8
    const textBottom = (row: { y: number; height: number }) => row.y + row.height / 2 + 8

    const fields = doLayout([widget('a'), widget('b')])
    expect(fieldTop(fields.rows[0]!) - fields.headerHeight).toBe(6)
    expect(fields.height - border - fieldBottom(fields.rows.at(-1)!)).toBe(6)

    const pins = doLayout([input('a'), input('b'), output('c')])
    expect(textTop(pins.rows[0]!) - pins.headerHeight).toBe(6)
    expect(pins.height - border - textBottom(pins.rows.at(-1)!)).toBe(6)

    const pinThenField = doLayout([input('a'), widget('b')])
    expect(textTop(pinThenField.rows[0]!) - pinThenField.headerHeight).toBe(6)
    expect(pinThenField.height - border - fieldBottom(pinThenField.rows.at(-1)!)).toBe(6)

    // A preview after a last row of pins ends the node like any boxed region.
    const withPanel = withPreviewRegion(pins, defaultTokens)
    const preview = withPanel.preview!
    expect(preview.y - (pins.rows.at(-1)!.y + pins.rows.at(-1)!.height)).toBe(defaultTokens.previewGap)
    expect(withPanel.height - (preview.y + preview.height)).toBe(defaultTokens.padBottom)
  })

  it('FR7 malformed widget row counts normalize to whole positive rows', () => {
    for (const [rows, expected] of [[Number.NaN, 1], [0, 1], [-3, 1], [2.5, 2]] as const) {
      const layout = layoutNode(
        schemaOf([widget('w')]), nodeData, defaultTokens, measure,
        Object.assign(() => ({ viewId: 'test', rows }), { representations: builtInWidgetLooks }),
      )
      expect(layout.rows[0]).toMatchObject({ kind: 'widget', height: expected * defaultTokens.rowHeight })
    }
  })

  it('auto width fits titles and opted-in static options but stays clamped', () => {
    const short = doLayout([output('x')], 'A')
    const long = doLayout([output('x')], 'A very long node display name indeed')
    expect(long.width).toBeGreaterThan(short.width)
    const absurd = doLayout([output('x')], 'x'.repeat(500))
    expect(absurd.width).toBe(defaultTokens.nodeMaxAutoWidth)

    const combo = (options: string[], fitOptions?: true) => schemaOf([widget('ratio', {
      widget: { widgetType: 'COMBO', options: { options }, ...(fitOptions ? { fitOptions } : {}) },
    })])
    const narrow = layoutNode(combo(['1:1']), nodeData, defaultTokens, measure, widgetMeasure)
    const choices = ['1:1', '2:3 (Portrait Photo)', '9:16 (Portrait Widescreen)']
    const ordinary = layoutNode(combo(choices), nodeData, defaultTokens, measure, widgetMeasure)
    expect(ordinary.width).toBe(narrow.width)
    const ratios = combo(choices, true)
    const first = layoutNode(ratios, { ...nodeData, values: { ratio: '1:1' } }, defaultTokens, measure, widgetMeasure)
    const selected = layoutNode(ratios, { ...nodeData, values: { ratio: '2:3 (Portrait Photo)' } }, defaultTokens, measure, widgetMeasure)
    expect(first.width).toBeGreaterThan(narrow.width)
    expect(selected.width).toBe(first.width)
  })

  it('keeps auto width independent of above-node execution-arm indicators', () => {
    const title = 'A Rather Long Adaptive KSampler'
    const ordinary = schemaOf([], title)
    const armed = { ...ordinary, executionArms: ['native', 'comfyui'] as const }
    const ordinaryLayout = layoutNode(ordinary, nodeData, defaultTokens, measure, widgetMeasure)
    const armedLayout = layoutNode(armed, nodeData, defaultTokens, measure, widgetMeasure)

    expect(ordinaryLayout.width).toBe(6 * title.length + TITLE_START + defaultTokens.padX + 8)
    expect(armedLayout.width).toBe(ordinaryLayout.width)
  })

  it('minimizes at its open width while retaining every endpoint', () => {
    const schema = schemaOf([
      input('required', { type: { kind: 'list', element: { kind: 'concrete', name: 'IMAGE' } } }),
      widget('value'),
      { kind: 'section', id: 'advanced', displayName: 'Advanced', collapsedByDefault: true, rows: [input('advanced')] },
      output('result', { type: { kind: 'union', names: ['IMAGE', 'MASK'] } }),
    ], 'A')
    const layout = layoutNode(schema, nodeData, defaultTokens, measure, widgetMeasure, {
      minimized: true,
      size: { width: 400, height: 300 },
    })
    expect(layout).toMatchObject({
      minimized: true,
      width: 400,
      height: defaultTokens.headerHeight + defaultTokens.padBottom,
      rows: [],
    })
    expect(layout.pins.map((pin) => `${pin.direction}:${pin.portId}`).sort()).toEqual([
      'in:advanced',
      'in:required',
      'in:value',
      'out:result',
      'out:value',
    ])
    expect(layout.pins.every((pin) => pin.minimized === true && pin.y === defaultTokens.headerHeight / 2)).toBe(true)
    expect(layout.pins.some((pin) => pin.type.kind === 'list')).toBe(true)
    expect(layout.pins.some((pin) => pin.type.kind === 'union')).toBe(true)
    // Folded, a minimized node's preview is its caption row under the title.
    const compact = withCompactPreviewRegion(layout, defaultTokens)
    expect(compact.preview).toMatchObject({
      compact: true,
      y: defaultTokens.headerHeight + defaultTokens.previewGap,
      height: defaultTokens.previewCaptionHeight,
    })
    // Opened by its caption, the picture takes its height on the open node.
    const openPreview = withPreviewRegion(
      layoutNode(schema, nodeData, defaultTokens, measure, widgetMeasure, { size: { width: 400, height: 300 } }),
      defaultTokens,
    ).preview!
    const opened = withPreviewRegion(layout, defaultTokens)
    expect(opened.preview).toEqual({ ...compact.preview, compact: undefined, height: openPreview.height })
    expect(opened.height).toBe(compact.height - defaultTokens.previewCaptionHeight + openPreview.height)

    // Opening or closing a section never changes the node's width: a long
    // label in the collapsed Advanced section widens it closed, open and minimized.
    const hiddenWide = schemaOf([
      output('result'),
      { kind: 'section', id: 'advanced', displayName: 'Advanced', collapsedByDefault: true, rows: [widget('a deliberately long advanced setting label')] },
    ], 'A')
    const closed = layoutNode(hiddenWide, nodeData, defaultTokens, measure, widgetMeasure)
    const expanded = layoutNode(hiddenWide, nodeData, defaultTokens, measure, widgetMeasure, { sectionOverrides: { advanced: false } })
    expect(closed.rows.some((row) => row.kind === 'widget')).toBe(false)
    expect(expanded.rows.some((row) => row.kind === 'widget')).toBe(true)
    expect(expanded.width).toBeGreaterThan(defaultTokens.nodeMinWidth)
    expect(closed.width).toBe(expanded.width)
    expect(layoutNode(hiddenWide, nodeData, defaultTokens, measure, widgetMeasure, { minimized: true }).width)
      .toBe(expanded.width)

    const familySchema = schemaOf([{
      kind: 'group',
      id: 'images',
      value: input('image'),
      keys: { kind: 'numbered', prefix: 'image', start: 0, pad: 0 },
      grows: 'link',
      minMembers: 1,
      maxMembers: 3,
    }])
    const familyNode = { ...nodeData, dynamic: { images: { members: ['image0'], seq: 1 } } }
    // The stored member is connected, so the group offers a spare member.
    const familyLayout = layoutNode(
      familySchema,
      familyNode,
      defaultTokens,
      measure,
      widgetMeasure,
      {
        minimized: true,
        elaborated: elaborateInterface(familySchema, familyNode, { ...EMPTY_CONNECTIVITY, isInputConnected: (port) => port === 'images.image0' }),
      },
    )
    expect(familyLayout.pins).toHaveLength(2)
    expect(familyLayout.pins).toEqual(expect.arrayContaining([
      expect.objectContaining({
        familyMember: true,
        address: { port: 'images.image0' },
      }),
      expect.objectContaining({
        familyMember: true,
        ghost: true,
        address: { port: 'images.image1' },
      }),
    ]))
    expect(familyLayout.pins.every((pin) => pin.minimized === true)).toBe(true)

    const zeroPortLayout = layoutNode(
      schemaOf([], 'Zero'),
      nodeData,
      defaultTokens,
      measure,
      widgetMeasure,
      { minimized: true },
    )
    expect(zeroPortLayout).toMatchObject({ minimized: true, rows: [], pins: [], width: defaultTokens.nodeMinWidth })
  })
})

describe('pins', () => {
  it('every input/output gets a pin centered on its row; widget pins included', () => {
    const l = doLayout([input('a'), widget('w'), output('x')])
    const pinIds = l.pins.map((p) => `${p.direction}:${p.portId}`).sort()
    expect(pinIds).toEqual(['in:a', 'in:w', 'out:w', 'out:x'])
    const row0 = l.rows[0]!
    const pinA = l.pins.find((p) => p.portId === 'a')!
    expect(pinA.y).toBe(row0.y + row0.height / 2)
  })

})

describe('manual size override', () => {
  const items = [input('a'), widget('w'), output('x')]
  const withSize = (width: number, height: number) =>
    layoutNode(schemaOf(items), nodeData, defaultTokens, measure, widgetMeasure, { size: { width, height } })

  it('natural layout records its own size as the resize floor', () => {
    const natural = doLayout(items)
    expect(natural.minWidth).toBe(defaultTokens.nodeMinWidth)
    expect(natural.minHeight).toBe(natural.height)
  })

  it('override grows the node; rows keep their positions', () => {
    const natural = doLayout(items)
    const l = withSize(natural.width + 80, natural.height + 60)
    expect(l.width).toBe(natural.width + 80)
    expect(l.height).toBe(natural.height + 60)
    expect(l.rows.map((r) => r.y)).toEqual(natural.rows.map((r) => r.y))
  })

  it('keeps an explicit width authoritative when the schema declares execution arms', () => {
    const schema = { ...schemaOf(items), executionArms: ['native', 'comfyui'] as const }
    const layout = layoutNode(schema, nodeData, defaultTokens, measure, widgetMeasure, {
      size: { width: defaultTokens.nodeMinWidth, height: 1 },
    })

    expect(layout.width).toBe(defaultTokens.nodeMinWidth)
  })

  it('gives one active core.text row all extra height and shifts following rows and pins', () => {
    const items = [
      widget('text', { type: { kind: 'concrete', name: 'STRING' }, widget: { widgetType: 'STRING', options: { multiline: true } } }),
      input('after'),
    ]
    const natural = doLayout(items)
    const grown = layoutNode(schemaOf(items), nodeData, defaultTokens, measure, widgetMeasure, {
      size: { width: natural.width, height: natural.height + 61 },
    })
    const multilineHeight = defaultTokens.rowGeometry.fieldInsetY * 2 + defaultTokens.multilineText.labelHeight +
      2 * defaultTokens.multilineText.lineHeight + 2 * defaultTokens.multilineText.padding
    expect(natural.rows[0]).toMatchObject({ kind: 'widget', height: multilineHeight })
    expect(grown.rows[0]).toMatchObject({ kind: 'widget', height: multilineHeight + 61 })
    expect(grown.rows[1]!.y - natural.rows[1]!.y).toBe(61)
    expect(grown.pins.find((pin) => pin.portId === 'after')!.y - natural.pins.find((pin) => pin.portId === 'after')!.y).toBe(61)
    expect(grown.minHeight).toBe(natural.height)
  })

  it('keeps each text box at its own height in lines and gives extra height only to the last one', () => {
    const text = (id: string) => widget(id, {
      type: { kind: 'concrete', name: 'STRING' },
      widget: { widgetType: 'STRING', options: { multiline: true } },
    })
    const items = [text('first'), widget('number'), text('second'), input('after')]
    const box = (lines: number) => defaultTokens.rowGeometry.fieldInsetY * 2 + defaultTokens.multilineText.labelHeight +
      lines * defaultTokens.multilineText.lineHeight + 2 * defaultTokens.multilineText.padding
    const sized = layoutNode(schemaOf(items), nodeData, defaultTokens, measure, widgetMeasure, {
      textBoxLines: { first: 5, second: 3 },
    })
    expect(sized.rows.map((row) => row.height)).toEqual([
      box(5), defaultTokens.rowHeight, box(3), defaultTokens.rowGeometry.portRowHeight,
    ])
    const grown = layoutNode(schemaOf(items), nodeData, defaultTokens, measure, widgetMeasure, {
      textBoxLines: { first: 5, second: 3 },
      size: { width: sized.width, height: sized.height + 61 },
    })
    expect(grown.rows.map((row) => row.height)).toEqual([
      box(5), defaultTokens.rowHeight, box(3) + 61, defaultTokens.rowGeometry.portRowHeight,
    ])
    expect(grown.rows[3]!.y - sized.rows[3]!.y).toBe(61)
    expect(grown.minHeight).toBe(sized.height)
    // Stored heights outside the limits clamp to 2 and 16 lines.
    const clamped = layoutNode(schemaOf(items), nodeData, defaultTokens, measure, widgetMeasure, {
      textBoxLines: { first: 1, second: 40 },
    })
    expect(clamped.rows.map((row) => row.kind === 'widget' ? row.rows : undefined)).toEqual([2, 1, 16, undefined])
  })

  it('projects one text box to a new line count while the rows below and the surplus row follow', () => {
    const text = (id: string) => widget(id, {
      type: { kind: 'concrete', name: 'STRING' },
      widget: { widgetType: 'STRING', options: { multiline: true } },
    })
    const items = [text('first'), text('second'), input('after')]
    const natural = doLayout(items)
    const grown = layoutNode(schemaOf(items), nodeData, defaultTokens, measure, widgetMeasure, {
      size: { width: natural.width, height: natural.height + 50 },
    })
    // The first box grows by three lines; the second keeps its 50 px surplus.
    const first = projectTextBoxLines(grown, 'first', 5, defaultTokens)
    const lines = defaultTokens.multilineText.lineHeight
    expect(first.rows[0]).toMatchObject({ rows: 5, height: natural.rows[0]!.height + 3 * lines })
    expect(first.rows[1]!.height).toBe(grown.rows[1]!.height)
    expect(first.height).toBe(grown.height + 3 * lines)
    expect(first.pins.find((pin) => pin.portId === 'after')!.y - grown.pins.find((pin) => pin.portId === 'after')!.y).toBe(3 * lines)
    // Sizing the surplus row itself replaces the surplus with whole lines.
    const second = projectTextBoxLines(grown, 'second', 4, defaultTokens)
    expect(second.rows[1]).toMatchObject({ rows: 4, height: natural.rows[1]!.height + 2 * lines })
    expect(second.height).toBe(natural.height + 2 * lines)
    expect(second.minHeight).toBe(natural.height + 2 * lines)
  })

  it('leaves core.line and every following row at natural geometry when manually grown', () => {
    const represented = widget('text', {
      type: { kind: 'concrete', name: 'STRING' },
      widget: {
        widgetType: 'STRING', options: { multiline: true },
        representations: {
          default: 'multiline', userSwitchable: true,
          representations: [
            { id: 'line', displayName: 'Single line', widget: { widgetType: 'STRING', options: {} } },
            { id: 'multiline', displayName: 'Multiline', widget: { widgetType: 'STRING', options: { multiline: true } } },
          ],
        },
      },
    })
    const items = [represented, input('after')]
    const natural = layoutNode(schemaOf(items), nodeData, defaultTokens, measure, widgetMeasure, {
      widgetRepresentations: { text: 'line' },
    })
    const grown = layoutNode(schemaOf(items), nodeData, defaultTokens, measure, widgetMeasure, {
      widgetRepresentations: { text: 'line' },
      size: { width: natural.width, height: natural.height + 61 },
    })
    expect(grown.rows).toEqual(natural.rows)
    expect(grown.pins).toEqual(natural.pins)
    expect(grown.height).toBe(natural.height + 61)
  })

  it('width clamps to nodeMinWidth, height clamps to the natural height', () => {
    const natural = doLayout(items)
    const l = withSize(1, 1)
    expect(l.width).toBe(defaultTokens.nodeMinWidth)
    expect(l.height).toBe(natural.height)
  })

  it('width override may exceed nodeMaxAutoWidth (manual beats auto clamp)', () => {
    const l = withSize(defaultTokens.nodeMaxAutoWidth + 200, 10)
    expect(l.width).toBe(defaultTokens.nodeMaxAutoWidth + 200)
  })
})

describe('in-node preview region', () => {

  it('gives the resize surplus to the preview while a text box keeps its own height', () => {
    const items = [widget('text', {
      type: { kind: 'concrete', name: 'STRING' },
      widget: { widgetType: 'STRING', options: { multiline: true } },
    })]
    const natural = doLayout(items)
    const base = layoutNode(schemaOf(items), nodeData, defaultTokens, measure, widgetMeasure, {
      size: {
        width: natural.width,
        height: natural.height + defaultTokens.previewGap + defaultTokens.previewDefaultHeight +
          defaultTokens.previewCaptionHeight + 90,
      },
    })
    const compact = withCompactPreviewRegion(base, defaultTokens)
    const active = withPreviewRegion(compact, defaultTokens)
    expect(compact.height).toBe(natural.height + defaultTokens.previewGap + defaultTokens.previewCaptionHeight)
    expect(compact.rows[0]!.height).toBe(natural.rows[0]!.height)
    expect(active.rows).toEqual(compact.rows)
    expect(active.preview?.height).toBe(defaultTokens.previewDefaultHeight + defaultTokens.previewCaptionHeight + 90)
    expect(active.height).toBe(base.height)
    expect(withPreviewRegion(base, defaultTokens)).toMatchObject({ rows: active.rows, height: active.height, preview: active.preview })
    expect(active.resizeHeightOffset).toBeUndefined()
    expect(withCompactPreviewRegion(base, defaultTokens)).toEqual(compact)
    // Resizing the node sizes the picture, never the text box.
    const resized = projectNodeLayoutHeight(active, active.height + 30, defaultTokens)
    expect(resized.rows).toEqual(active.rows)
    expect(resized.preview!.height).toBe(active.preview!.height + 30)
  })
})

describe('in-node text output region', () => {

  it('shows at least two rows and at most six by default, and folds to the caption', () => {
    const base = doLayout([widget('w')])
    const caption = defaultTokens.previewCaptionHeight
    const row = defaultTokens.rowHeight
    expect(withTextOutputRegion(base, defaultTokens, 1).textOutput?.height).toBe(caption + row * 2)
    expect(withTextOutputRegion(base, defaultTokens, 4).textOutput?.height).toBe(caption + row * 4)
    expect(withTextOutputRegion(base, defaultTokens, 20).textOutput?.height).toBe(caption + row * 6)
    const folded = withTextOutputRegion(base, defaultTokens, 20, true)
    expect(folded.textOutput).toMatchObject({ height: caption, folded: true })
    expect(folded.height).toBe(withTextOutputRegion(base, defaultTokens, 20).height - row * 6)
  })

  it('takes the node height by the pixel, at least two rows, and keeps the text boxes', () => {
    const base = doLayout([widget('prompt', { type: { kind: 'concrete', name: 'STRING' }, widget: { widgetType: 'STRING', options: { multiline: true } } }), widget('w')])
    const caption = defaultTokens.previewCaptionHeight
    const row = defaultTokens.rowHeight
    const two = withTextOutputRegion(base, defaultTokens, 1)
    // A node made two and a half rows taller gives all of it to the region.
    const taller = withTextOutputRegion({ ...base, height: two.height + row * 2.5 }, defaultTokens, 1)
    expect(taller.textOutput?.height).toBe(caption + row * 4.5)
    expect(taller.height).toBe(two.height + row * 2.5)
    expect(taller.rows).toEqual(two.rows)
    // Sized shorter than two rows, it keeps two.
    expect(withTextOutputRegion({ ...base, height: base.minHeight + 1 }, defaultTokens, 6).textOutput?.height).toBe(caption + row * 2)
    expect(two.minHeight).toBe(two.height)
    // Dragging the bar moves the edge with the pointer.
    const dragged = projectNodeLayoutHeight(two, two.height + 7, defaultTokens)
    expect(dragged.textOutput?.height).toBe(caption + row * 2 + 7)
    expect(dragged.height).toBe(two.height + 7)
    expect(dragged.rows).toEqual(two.rows)
    expect(projectNodeLayoutHeight(two, 0, defaultTokens).textOutput?.height).toBe(caption + row * 2)
  })

})

describe('sections', () => {
  const section = (
    id: string,
    rows: NodeSchema['body'],
    over: Partial<Omit<Extract<NodeSchema['body'][number], { kind: 'section' }>, 'kind' | 'id' | 'rows'>> = {},
  ) => ({ kind: 'section' as const, id, rows, ...over })
  const items: NodeSchema['body'] = [
    input('a'),
    section('adv', [widget('w'), input('b', { optional: true })], { displayName: 'Advanced' }),
    output('x'),
  ]
  const layout = (opts: Parameters<typeof layoutNode>[5] = {}) =>
    layoutNode(schemaOf(items), nodeData, defaultTokens, measure, widgetMeasure, opts)

  it('omits hidden compatibility inputs without mutating their stored values', () => {
    const node = { ...nodeData, values: { provider: 'vision.depth.v2' } }
    const l = layoutNode(
      schemaOf([widget('model'), widget('provider', { hidden: true })]),
      node,
      defaultTokens,
      measure,
      widgetMeasure,
    )
    expect(l.rows.filter((row) => row.kind === 'widget').map((row) => row.inputId)).toEqual(['model'])
    expect(l.pins.some((pin) => pin.portId === 'provider')).toBe(false)
    expect(node.values).toEqual({ provider: 'vision.depth.v2' })
  })

  it('hides a choice subtree without hiding sibling controls or losing literals', () => {
    for (const hidden of [false, true]) {
      const schema = schemaOf([widget('prefix'), {
        kind: 'choice',
        id: 'codec',
        required: true,
        shared: [],
        ...(hidden ? { hidden: true as const } : {}),
        options: [{ key: 'h264', rows: [
          widget('crf'),
          { kind: 'choice', id: 'nested', required: true, shared: [], options: [{ key: 'on', rows: [widget('quality')] }] },
        ] }],
      }])
      const node = { ...nodeData, values: { 'codec.crf': 23, 'codec.nested.quality': 7 } }
      const layout = layoutNode(schema, node, defaultTokens, measure, widgetMeasure)
      expect(layout.rows.filter((row) => row.kind === 'widget').map((row) => row.inputId)).toEqual(hidden
        ? ['prefix'] : ['prefix', 'codec', 'codec.crf', 'codec.nested', 'codec.nested.quality'])
      expect(layout.pins.some((pin) => String(pin.portId).startsWith('codec'))).toBe(!hidden)
      expect(node.values).toEqual({ 'codec.crf': 23, 'codec.nested.quality': 7 })
    }
  })

  it('draws Advanced as a box around its rows, a group and its growth row included', () => {
    const nestedOnly: NodeSchema['body'][number] = {
      kind: 'group',
      id: 'items',
      member: [{
        kind: 'group',
        id: 'sub',
        value: input('value', { optional: true }),
        keys: { kind: 'numbered', prefix: 'value', start: 0, pad: 0 },
        grows: 'link',
        minMembers: 0,
        maxMembers: 2,
      }],
      keys: { kind: 'numbered', prefix: 'item', start: 0, pad: 0 },
      grows: 'link',
      minMembers: 0,
      maxMembers: 2,
    }
    const l = layoutNode(
      schemaOf([section('advanced', [nestedOnly], { displayName: 'Advanced' })]),
      nodeData,
      defaultTokens,
      measure,
      widgetMeasure,
    )
    expect(l.rows).toMatchObject([
      { kind: 'section', sectionId: 'advanced', box: 'section', collapsed: false },
      // A group that declares a maximum carries it to its header: "0 of 2".
      { kind: 'section', sectionId: 'group:items', box: 'group', collapsed: false, count: 0, maxCount: 2 },
      { kind: 'growth', construct: 'items' },
    ])
    expect(l.boxes).toMatchObject([
      { id: 'advanced', depth: 1, first: 0, last: 2 },
      { id: 'group:items', depth: 2, first: 1, last: 2 },
    ])
    const [outer, inner] = l.boxes!
    const growth = l.rows[2]!
    expect(outer!.y).toBe((l.rows[0] as { top: number }).top)
    expect(inner!.x).toBeGreaterThan(outer!.x)
    expect(inner!.y + inner!.height).toBeGreaterThan(growth.y + growth.height - defaultTokens.rowGeometry.fieldInsetY)
    expect(outer!.y + outer!.height).toBeGreaterThan(inner!.y + inner!.height)
  })

  it('narrows a field by 8 px a side in one box and 9 more per level, its outline past the pins', () => {
    const member = { kind: 'group' as const, id: 'loras', member: [widget('name'), widget('strength')],
      keys: { kind: 'numbered' as const, prefix: 'lora', start: 0, pad: 0 }, grows: 'button' as const, minMembers: 1 }
    const l = layoutNode(
      schemaOf([widget('outside'), section('outer', [widget('one'), member], { displayName: 'Outer' })]),
      nodeData, defaultTokens, measure, widgetMeasure,
    )
    const insetOf = (id: string) => (l.rows.find((r) => r.kind === 'widget' && r.inputId === id) as { inset: number }).inset
    // A group that declares no maximum shows its count alone.
    expect(l.rows.find((r) => r.kind === 'section' && r.sectionId === 'group:loras')).toMatchObject({ count: 1 })
    expect(l.rows.find((r) => r.kind === 'section' && r.sectionId === 'group:loras')).not.toHaveProperty('maxCount')
    const outside = insetOf('outside')
    // section > group > member: three boxes deep.
    expect([insetOf('one'), insetOf('loras.lora0.name')]).toEqual([outside + 8, outside + 8 + 9 + 9])
    const outer = l.boxes!.find((b) => b.id === 'outer')!
    expect(insetOf('one') - (outer.x + canvasPaintTokens.node.box.stroke)).toBe(8)
    expect(outer.x - defaultTokens.pinRadius).toBeGreaterThanOrEqual(1)
  })

  it('a row inside its member box draws only its own label; pins and a one-row member keep the full name', () => {
    const numbered = (prefix: string) => ({ kind: 'numbered' as const, prefix, start: 0, pad: 0 })
    const l = doLayout([
      { kind: 'group', id: 'loras', member: [widget('name'), input('clip'), output('out')], keys: numbered('lora'), grows: 'button', minMembers: 1 },
      { kind: 'group', id: 'ones', member: [widget('w')], keys: numbered('one'), grows: 'button', minMembers: 1 },
    ])
    const field = l.rows.find((row) => row.kind === 'widget' && row.inputId === 'loras.lora0.name')
    expect(field).toMatchObject({ label: 'name', name: 'lora 1 name' })
    const ports = l.rows.filter((row) => row.kind === 'ports')
    expect(ports.map((row) => [row.input?.label, row.input?.name, row.output?.label, row.output?.name]))
      .toEqual([['clip', 'lora 1 clip', 'out', 'lora 1 out']])
    // A pin is named away from the box: in its tooltip and in wire menus.
    expect(l.pins.filter((pin) => pin.portId.startsWith('loras.')).map((pin) => pin.label).sort())
      .toEqual(['lora 1 clip', 'lora 1 name', 'lora 1 name', 'lora 1 out'])
    // A member of one row has no box to name it, so its row keeps the member's label.
    const one = l.rows.find((row) => row.kind === 'widget' && row.inputId === 'ones.one0.w')
    expect(one).toMatchObject({ label: 'one 1 w' })
    expect(one).not.toHaveProperty('name')
  })

  it('opening or closing a box moves neither its name nor any row above it', () => {
    const nested: NodeSchema['body'] = [
      input('a'),
      widget('top'),
      section('outer', [
        widget('w1'),
        {
          kind: 'group',
          id: 'loras',
          member: [widget('name'), widget('strength')],
          keys: { kind: 'numbered', prefix: 'lora', start: 0, pad: 0 },
          grows: 'button',
          minMembers: 2,
        },
        section('inner', [widget('q')], { displayName: 'Inner', openName: false }),
      ], { displayName: 'Outer' }),
      widget('after'),
      output('x'),
    ]
    const key = (row: { kind: string }) =>
      'inputId' in row ? `${row.kind}:${String(row.inputId)}`
        : 'sectionId' in row ? `${row.kind}:${String(row.sectionId)}`
          : 'input' in row && row.input ? `ports:${String((row.input as { portId: string }).portId)}`
            : row.kind
    for (const box of ['outer', 'group:loras', 'inner']) {
      const [open, closed] = [false, true].map((shut) =>
        layoutNode(schemaOf(nested), nodeData, defaultTokens, measure, widgetMeasure, {
          sectionOverrides: { [box]: shut },
        }))
      const at = (l: typeof open) => l!.rows.findIndex((row) => row.kind === 'section' && row.sectionId === box)
      const above = (l: typeof open) => l!.rows.slice(0, at(l)).map((row) => [key(row), row.y])
      expect(at(open), box).toBeGreaterThan(0)
      expect(above(closed), box).toEqual(above(open))
      const [openHeader, closedHeader] = [open, closed].map((l) => l!.rows[at(l)] as { top: number; tab?: boolean })
      // A box with no name while open shows only a tab on its top edge.
      if (!openHeader!.tab) expect(closedHeader!.top, box).toBe(openHeader!.top)
      expect(closed!.height, box).toBeLessThan(open!.height)
    }
  })

  it('lists every port a closed box hides, wired or not, for a wire dropped on its row', () => {
    const l = layout({ sectionOverrides: { adv: true }, connectedPorts: new Set(['in:b']) })
    const row = l.rows.find((r) => r.kind === 'section')!
    expect(row.kind === 'section' && row.hiddenPorts?.map((p) => [p.portId, p.direction, p.widgetBacked ?? false]))
      .toEqual([['w', 'in', true], ['b', 'in', false]])
    expect(layout().rows.find((r) => r.kind === 'section')).not.toHaveProperty('hiddenPorts')
  })

  it.each(['button', 'filled', 'link'] as const)('gives stored %s-grown members crosses above the minimum, but none on offered members', (grows) => {
    const group: NodeSchema['body'][number] = {
      kind: 'group',
      id: 'prompts',
      value: widget('prompt'),
      keys: { kind: 'numbered', prefix: 'prompt', start: 0, pad: 0 },
      grows,
      minMembers: 2,
    }
    const fields = (members: string[], tokens = defaultTokens) => {
      const node = { ...nodeData, dynamic: { prompts: { members } }, values: Object.fromEntries(members.map((key) => [`prompts.${key}`, 7])) }
      const l = layoutNode(schemaOf([widget('top'), group]), node, tokens, measure, widgetMeasure)
      const outline = l.boxes!.find((b) => b.id === 'group:prompts')!
      // From the inner side of the group's outline to the node's right edge.
      const outlineRight = l.width - (outline.x + outline.width - canvasPaintTokens.node.box.stroke)
      return l.rows.flatMap((r) => r.kind === 'widget'
        ? [{ id: r.inputId, inset: r.inset, cross: r.crossInset, remove: r.remove, right: l.width - r.inset - (r.width ?? l.width - r.inset * 2), outlineRight }]
        : [])
    }
    const cross = canvasPaintTokens.node.box.cross
    const [top, ...members] = fields(['prompt0', 'prompt1', 'prompt2'])
    expect(top).toMatchObject({ id: 'top', cross: undefined, right: top!.inset })
    expect(members.filter((m) => m.remove !== undefined).map((m) => m.id)).toEqual(['prompts.prompt0', 'prompts.prompt1', 'prompts.prompt2'])
    for (const member of members.filter((m) => m.remove !== undefined)) {
      // The cross stands as far inside the outline as before the field's end.
      expect(member.cross! - member.outlineRight).toBe(cross.fieldGap)
      expect(member.right - (member.cross! + cross.size)).toBe(cross.fieldGap)
    }
    expect(members.filter((m) => m.remove === undefined).map((m) => m.id)).toEqual(grows === 'button' ? [] : ['prompts.prompt3'])
    expect(fields(['prompt0']).filter((m) => m.remove !== undefined)).toEqual([])
    expect(fields(['prompt0', 'prompt1'], { ...defaultTokens, memberRemoveCross: false }).every((field) => field.cross === undefined && field.right === field.inset)).toBe(true)
  })

  it('puts the remove cross on an output-only member, but not a count-driven member', () => {
    const group = {
      kind: 'group' as const, id: 'items', value: output('value'),
      keys: { kind: 'numbered' as const, prefix: 'm', start: 0, pad: 0 }, grows: 'link' as const, minMembers: 0,
    }
    const node = { ...nodeData, dynamic: { items: { members: ['m0', 'm1'], seq: 2 } } }
    const layout = layoutNode(schemaOf([group]), node, defaultTokens, measure, widgetMeasure)
    const rows = layout.rows.filter((row) => row.kind === 'ports')
    expect(rows.flatMap((row) => row.remove === undefined ? [] : [row.remove.member])).toEqual(['m0', 'm1'])
    expect(rows.filter((row) => row.remove !== undefined).every((row) => row.crossInset !== undefined)).toBe(true)
    const counted = layoutNode(schemaOf([{ ...group, grows: { count: '2' } }]), node, defaultTokens, measure, widgetMeasure)
    expect(counted.rows.filter((row) => row.kind === 'ports').every((row) => row.remove === undefined && row.crossInset === undefined)).toBe(true)
  })

  it('draws no box for a group hidden by its visible, and its box again while a member is wired', () => {
    const schema = schemaOf([widget('top'), {
      kind: 'group', id: 'prompts', displayName: 'Prompts', visible: false,
      value: widget('prompt'), keys: { kind: 'numbered', prefix: 'prompt', start: 0, pad: 0 }, grows: 'button', minMembers: 1,
    }])
    const node = { ...nodeData, dynamic: { prompts: { members: ['prompt0'] } } }
    const hidden = layoutNode(schema, node, defaultTokens, measure, widgetMeasure)
    expect(hidden.boxes ?? []).toEqual([])
    expect(hidden.rows.map((row) => row.kind)).toEqual(['widget'])
    const wired = { ...EMPTY_CONNECTIVITY, isInputConnected: (port: string) => port === 'prompts.prompt0', inputPorts: () => ['prompts.prompt0'] }
    const shown = layoutNode(schema, node, defaultTokens, measure, widgetMeasure, { elaborated: elaborateInterface(schema, node, wired) })
    expect(shown.boxes?.map((b) => b.id)).toEqual(['group:prompts'])
  })

  it('leaves a step under an inner box or add row in a box, and bottomGap under a field', () => {
    const box = canvasPaintTokens.node.box
    const sides = { field: box.bottomGap, outline: box.step }
    const stroke = box.stroke
    const lay = (body: NodeSchema['body'], dynamic = {}) =>
      layoutNode(schemaOf(body), { ...nodeData, dynamic }, defaultTokens, measure, widgetMeasure)
    const outline = (l: ReturnType<typeof lay>, id: string) => l.boxes!.find((b) => b.id === id)!
    const prompts = (maxMembers: number) => ({
      kind: 'group' as const, id: 'p', displayName: 'P', keys: { kind: 'numbered' as const, prefix: 'p', start: 0, pad: 0 },
      member: [widget('text'), widget('weight')], grows: 'button' as const, minMembers: 1, maxMembers, addLabel: 'Add',
    })
    // A group ending in its add row: the add row's outline stands a step above the group's.
    const adding = lay([prompts(4), widget('after')], { p: { members: ['p0'] } })
    const add = adding.rows.find((row) => row.kind === 'growth')!
    const addOutlineBottom = add.y + add.height - defaultTokens.rowGeometry.fieldInsetY
    const group = outline(adding, 'group:p')
    expect(group.y + group.height - stroke - addOutlineBottom).toBe(sides.outline)
    // A group at its most members ends in a member box: a step again.
    const full = lay([prompts(1), widget('after')], { p: { members: ['p0'] } })
    const member = outline(full, 'member:p.p0')
    const fullGroup = outline(full, 'group:p')
    expect(fullGroup.y + fullGroup.height - stroke - (member.y + member.height)).toBe(sides.outline)
    // A section ending in a field: the field's own inset.
    const fielded = lay([{ kind: 'section', id: 's', displayName: 'S', rows: [widget('a')] }, widget('after')])
    const field = fielded.rows.find((row) => row.kind === 'widget' && row.inputId === 'a')!
    const section = outline(fielded, 's')
    expect(section.y + section.height - stroke - (field.y + field.height - defaultTokens.rowGeometry.fieldInsetY)).toBe(sides.field)
    // A box that ends the node is as far from its bottom edge as from its side.
    const ending = lay([widget('before'), { kind: 'section', id: 's', displayName: 'S', rows: [widget('a')] }])
    const last = outline(ending, 's')
    expect(ending.height - (last.y + last.height)).toBe(last.x)
  })

  it('gives a group add row as much room above as below, and keeps member boxes apart', () => {
    const box = canvasPaintTokens.node.box
    const inset = defaultTokens.rowGeometry.fieldInsetY
    const group = (member: Partial<NodeSchema['body'][number]>, minMembers: number) => ({
      kind: 'group' as const, id: 'p', displayName: 'P', keys: { kind: 'numbered' as const, prefix: 'p', start: 0, pad: 0 },
      grows: 'button' as const, minMembers, maxMembers: 4, addLabel: 'Add', ...member,
    }) as NodeSchema['body'][number]
    const lay = (body: NodeSchema['body'], members: string[]) =>
      layoutNode(schemaOf(body), { ...nodeData, dynamic: { p: { members } } }, defaultTokens, measure, widgetMeasure)
    /** From what ends above the add row to its lit top edge, and from the line under it to the group's outline. */
    const room = (l: ReturnType<typeof lay>, endAbove: number) => {
      const add = l.rows.find((row) => row.kind === 'growth')!
      const outline = l.boxes!.find((b) => b.id === 'group:p')!
      return { above: add.y + inset - endAbove, below: outline.y + outline.height - box.stroke - (add.y + add.height) }
    }
    const boxes = lay([group({ member: [widget('text'), widget('weight')] }, 1), widget('after')], ['p0', 'p1'])
    const [first, second] = ['member:p.p0', 'member:p.p1'].map((id) => boxes.boxes!.find((b) => b.id === id)!)
    expect(second!.y - (first!.y + first!.height)).toBe(box.memberGap)
    const rows = lay([group({ value: widget('text') }, 1), widget('after')], ['p0'])
    const field = rows.rows.find((row) => row.kind === 'widget' && row.inputId === 'p.p0')!
    const empty = lay([group({ value: widget('text') }, 0), widget('after')], [])
    const header = empty.rows.find((row) => row.kind === 'section')!
    for (const r of [
      room(boxes, second!.y + second!.height),
      room(rows, field.y + field.height - inset),
      room(empty, header.y + header.height),
    ]) {
      expect(r.below).toBe(box.step - inset)
      expect(r.above).toBe(r.below)
    }
    // A box header under a field or a pin row stands `headerGap` below it.
    for (const above of [widget('top'), input('top')]) {
      const l = lay([above, { kind: 'section', id: 's', displayName: 'S', rows: [widget('a')] }], [])
      const row = l.rows[0]!
      const section = l.boxes!.find((b) => b.id === 's')!
      expect(section.y - (row.y + row.height - inset)).toBe(box.headerGap)
    }
    // After a box, open or closed, the next box header and the next field stand `boxGap` under its outline.
    for (const closed of [false, true]) {
      const l = layoutNode(schemaOf([
        { kind: 'section', id: 's', displayName: 'S', rows: [widget('a')] },
        { kind: 'section', id: 't', displayName: 'T', rows: [widget('b')] },
        { kind: 'section', id: 'u', displayName: 'U', rows: [widget('c')] },
        widget('after'),
      ]), nodeData, defaultTokens, measure, widgetMeasure, { sectionOverrides: { s: closed, t: false, u: closed } })
      const [s, t, u] = ['s', 't', 'u'].map((id) => l.boxes!.find((b) => b.id === id)!)
      const after = l.rows.find((row) => row.kind === 'widget' && row.inputId === 'after')!
      expect(t!.y - (s!.y + s!.height)).toBe(box.boxGap)
      expect(after.y + inset - (u!.y + u!.height)).toBe(box.boxGap)
    }
  })

  it('keeps declared Advanced members continuous without enclosing primary rows or outputs', () => {
    const l = layoutNode(
      schemaOf([
        input('before'),
        section('advanced', [input('tuning'), input('expert')], { displayName: 'Advanced' }),
        input('after'),
        output('first'),
        output('second'),
      ]),
      nodeData,
      defaultTokens,
      measure,
      widgetMeasure,
    )
    expect(l.rows).toMatchObject([
      { kind: 'ports', input: { portId: 'before' }, output: { portId: 'first' } },
      { kind: 'ports', input: { portId: 'after' }, output: { portId: 'second' } },
      { kind: 'section', sectionId: 'advanced' },
      { kind: 'ports', input: { portId: 'tuning' } },
      { kind: 'ports', input: { portId: 'expert' } },
    ])
    const [group] = l.boxes!
    expect(group).toMatchObject({ id: 'advanced', first: 2, last: 4 })
    expect(group!.y + group!.height).toBeGreaterThan(l.rows[4]!.y + l.rows[4]!.height - defaultTokens.rowGeometry.fieldInsetY)
    expect(l.pins.find((pin) => pin.portId === 'second')!.y).toBeLessThan(group!.y)
  })

  it('keeps connected Advanced sockets as collapsed disclosure proxies', () => {
    const schema = schemaOf([section('advanced', [input('socket'), widget('value')], { displayName: 'Advanced', collapsedByDefault: true })])
    const l = layoutNode(schema, nodeData, defaultTokens, measure, widgetMeasure, {
      connectedPorts: new Set(['in:socket', 'in:value', 'tap:value']),
    })
    expect(l.rows).toMatchObject([{ kind: 'section', collapsed: true }])
    const center = (l.rows[0] as { top: number }).top + (defaultTokens.rowHeight - defaultTokens.rowGeometry.fieldInsetY * 2) / 2
    expect(l.pins).toMatchObject([
      { portId: 'socket', direction: 'in', collapsedSection: 'advanced' },
      { portId: 'value', direction: 'in', collapsedSection: 'advanced' },
      { portId: 'value', direction: 'out', widgetTap: true, collapsedSection: 'advanced' },
    ])
    // Two pins at one end overlap in a cluster around the closed row's
    // middle, 7 apart; one pin sits on the middle.
    expect(l.pins.map((pin) => pin.y)).toEqual([center - 3.5, center + 3.5, center])
    expect(l.boxes).toMatchObject([{ id: 'advanced', closed: true, first: 0, last: 0 }])
  })

  it('keeps declared Advanced outputs inside the enclosure and proxies connected outputs when collapsed', () => {
    const schema = schemaOf([
      input('primary'),
      section('advanced', [input('tuning'), output('diagnostic')], { displayName: 'Advanced' }),
      output('result'),
    ])
    const expanded = layoutNode(schema, nodeData, defaultTokens, measure, widgetMeasure)
    expect(expanded.rows).toMatchObject([
      { kind: 'ports', input: { portId: 'primary' }, output: { portId: 'result' } },
      { kind: 'section', sectionId: 'advanced', collapsed: false },
      {
        kind: 'ports',
        input: { portId: 'tuning' },
        output: { portId: 'diagnostic' },
      },
    ])
    expect(expanded.boxes).toMatchObject([{ id: 'advanced', first: 1, last: 2 }])
    expect(expanded.pins.filter((pin) => ['tuning', 'diagnostic'].includes(pin.portId))).toHaveLength(2)

    const collapsed = layoutNode(schema, nodeData, defaultTokens, measure, widgetMeasure, {
      sectionOverrides: { advanced: true },
      connectedPorts: new Set(['in:tuning', 'out:diagnostic']),
    })
    expect(collapsed.rows).toMatchObject([
      { kind: 'ports', input: { portId: 'primary' }, output: { portId: 'result' } },
      { kind: 'section', sectionId: 'advanced', collapsed: true },
    ])
    expect(collapsed.pins.map((pin) => pin.portId)).toEqual(['primary', 'result', 'tuning', 'diagnostic'])
    expect(collapsed.pins.slice(2)).toMatchObject([
      { direction: 'in', collapsedSection: 'advanced' },
      { direction: 'out', collapsedSection: 'advanced' },
    ])
    expect(collapsed.boxes).toMatchObject([{ id: 'advanced', closed: true }])
  })

  it('keeps chosen required sockets and connected outputs in the opted-in section', () => {
    const schema = schemaOf([
      { kind: 'editor', id: 'controls', widget: { widgetType: 'TEST', options: {
        sectionPresentation: { more: { connectedPorts: true, summaryNote: 'hint' } }, prominentNote: 'result',
      } } },
      section('more', [{ kind: 'note', id: 'hint', text: 'Encoded' }, { kind: 'choice', id: 'format', required: true, shared: [],
        options: [{ key: 'encoded', rows: [input('codec'), output('data'), output('unused')] }],
      }], { collapsedByDefault: true }),
      { kind: 'note', id: 'result', text: 'Ready' },
    ])
    const layout = (ports: string[], collapsed = true) => layoutNode(schema, nodeData, defaultTokens, measure, widgetMeasure, {
      connectedPorts: new Set(['in:format.codec', 'tap:format.unused', ...ports]), sectionOverrides: { more: collapsed },
    })
    expect(layout([]).rows[1]).toMatchObject({ summary: 'Encoded' })
    expect(layout(['out:format.data', 'out:format.unused']).rows[1]).toMatchObject({ summary: '2 connected' })
    expect(layout(['out:format.data'], false).rows[1]).not.toHaveProperty('summary')
    const l = layout(['out:format.data'])
    expect(l.rows).toMatchObject([
      { kind: 'widget' },
      { kind: 'section', collapsed: true, summary: '1 connected' },
      { input: { portId: 'format.codec' } },
      { output: { portId: 'format.data' } },
      { kind: 'note', text: 'Ready', prominent: true },
    ])
    expect(l.boxes).toMatchObject([{ id: 'more', first: 1, last: 3 }])
  })

  it('keeps the named output beside its result or immediately below it before expanded outputs', () => {
    const schema = schemaOf([
      { kind: 'editor', id: 'controls', widget: { widgetType: 'TEST', options: { prominentNote: 'result', prominentOutput: 'video' } } },
      { kind: 'note', id: 'result', text: '320 x 192 / ~17 frames / 2.25 fps' },
      section('more', [output('images')]), output('video'),
    ])
    const rows = (nodeMaxAutoWidth: number) => layoutNode(schema, nodeData, { ...defaultTokens, nodeMaxAutoWidth }, measure, widgetMeasure, { size: { width: 160, height: 100 } }).rows.slice(1)
    expect(rows(320)).toMatchObject([{ output: { portId: 'video', result: '320 x 192 / ~17 frames / 2.25 fps' } }, { kind: 'section' }, { output: { portId: 'images' } }])
    expect(rows(160)).toMatchObject([{ kind: 'note', prominent: true }, { output: { portId: 'video' } }, { kind: 'section' }, { output: { portId: 'images' } }])
  })

  it('hides a compatibility selector and its outline without flattening stored paths or exposing dormant fields', () => {
    const schema = schemaOf([
      { kind: 'editor', id: 'controls', widget: { widgetType: 'TEST', options: { hiddenChoices: ['mode'] } } },
      { kind: 'choice', id: 'mode', required: true, shared: [], options: [
        { key: 'off', rows: [] }, { key: 'old', rows: [section('selection', [widget('range')])] },
      ] },
    ])
    const layout = (selected: string) => layoutNode(schema, { ...nodeData, values: { 'mode.range': 3 }, dynamic: { mode: { selected } } }, defaultTokens, measure, widgetMeasure)
    expect(layout('off').rows).toHaveLength(1)
    expect(layout('old').boxes).toMatchObject([{ id: 'mode.selection' }])
    expect(layout('old').rows).toMatchObject([{ kind: 'widget' }, { kind: 'section' }, { inputId: 'mode.range' }])
  })

  it('keeps Advanced bounds aligned when a primary text row is resized', () => {
    const schema = schemaOf([
      widget('prompt', { widget: { widgetType: 'STRING', options: { multiline: true } } }),
      section('advanced', [widget('tuning')], { displayName: 'Advanced' }),
    ])
    const base = layoutNode(schema, nodeData, defaultTokens, measure, widgetMeasure, {
      sectionOverrides: { advanced: false },
    })
    const resized = projectNodeLayoutHeight(base, base.height + 48, defaultTokens)
    expect(resized.boxes![0]!.y).toBe(base.boxes![0]!.y + 48)
    expect(resized.boxes![0]!.height).toBe(base.boxes![0]!.height)
  })

  it('emits a section header row at its declared position', () => {
    const l = layout()
    expect(l.rows.map((r) => r.kind)).toEqual(['ports', 'section', 'widget', 'ports'])
    expect(l.rows[1]).toMatchObject({ kind: 'section', sectionId: 'adv', label: 'Advanced', collapsed: false })
  })

  it('expanded sections show member rows and pins', () => {
    const l = layout()
    const pinIds = l.pins.map((p) => `${p.direction}:${p.portId}`).sort()
    expect(pinIds).toEqual(['in:a', 'in:b', 'in:w', 'out:w', 'out:x'])
  })

  it('collapsing hides optional unwired sockets and fields without removing their held-wire discovery', () => {
    const l = layout({ sectionOverrides: { adv: true } })
    // Output x pairs into input a's socket row (top-down pairing), so hiding
    // b's row leaves just the paired row and the section header.
    expect(l.rows.map((r) => r.kind)).toEqual(['ports', 'section'])
    expect(l.rows[1]).toMatchObject({ kind: 'section', collapsed: true })
    const pinIds = l.pins.map((p) => `${p.direction}:${p.portId}`).sort()
    expect(pinIds).toEqual(['in:a', 'out:x'])
    expect(l.rows[1]).toMatchObject({ hiddenPorts: [
      { portId: 'w', direction: 'in', widgetBacked: true },
      { portId: 'b', direction: 'in', optional: true },
    ] })

    const schema = schemaOf([section('closed', [
      input('required'), input('optional', { optional: true }), widget('field'),
      widget('forced', { forceInput: true }), output('result'),
    ], { collapsedByDefault: true })])
    for (const wired of [false, true]) {
      const closed = layoutNode(schema, nodeData, defaultTokens, measure, widgetMeasure, {
        connectedPorts: new Set(wired ? ['in:optional', 'in:field', 'tap:field', 'out:result'] : []),
      })
      expect(closed.pins.map((pin) => `${pin.direction}:${pin.portId}`).sort()).toEqual(wired
        ? ['in:field', 'in:optional', 'in:required', 'out:field', 'out:result']
        : ['in:forced', 'in:required'])
      expect(closed.rows[0]).toMatchObject({ hiddenPorts: expect.arrayContaining([
        { portId: 'result', direction: 'out', address: { port: 'result' }, label: 'result', type: { kind: 'concrete', name: 'IMAGE' } },
      ]) })
    }
  })

  it('draws at most three pins on a closed box side, wired first, and stacks further wires on the last', () => {
    const sockets = ['s1', 's2', 's3', 's4', 's5']
    const schema = schemaOf([section('more', sockets.map((id) => input(id)), { displayName: 'More', collapsedByDefault: true })])
    const pinsOf = (wired: readonly string[]) => layoutNode(schema, nodeData, defaultTokens, measure, widgetMeasure, {
      connectedPorts: new Set(wired.map((id) => `in:${id}`)),
    }).pins
    const center = (pins: ReturnType<typeof pinsOf>) => pins.find((pin) => pin.portId === 's1')!.y
    // One wire: the wired pin leads, then the first unwired ones; s3 and s5 are not drawn.
    const one = pinsOf(['s4'])
    expect(one.map((pin) => pin.portId)).toEqual(['s4', 's1', 's2'])
    expect(one.map((pin) => pin.y - center(one))).toEqual([-6, 0, 6])
    expect(one.some((pin) => pin.stacked)).toBe(false)
    // Five wires: three are drawn; s4 and s5 end on s3, the last drawn pin.
    const all = pinsOf(sockets)
    expect(all.map((pin) => [pin.portId, pin.stacked ?? false])).toEqual([
      ['s1', false], ['s2', false], ['s3', false], ['s4', true], ['s5', true],
    ])
    expect(new Set(all.slice(2).map((pin) => pin.y)).size).toBe(1)
  })

  it('connected members of a collapsed section keep pins anchored on the header row', () => {
    const l = layout({ sectionOverrides: { adv: true }, connectedPorts: new Set(['in:b']) })
    const pinB = l.pins.find((p) => p.portId === 'b')!
    const closed = l.boxes!.find((b) => b.closed)!
    expect(pinB.y).toBe(closed.y + closed.height / 2)
    expect(pinB.optional).toBe(true)
    // The unconnected member stays hidden.
    expect(l.pins.find((p) => p.portId === 'w')).toBeUndefined()
  })

  it('collapse reduces the natural height and the resize floor', () => {
    const open = layout()
    const closed = layout({ sectionOverrides: { adv: true } })
    expect(closed.height).toBeLessThan(open.height)
    expect(closed.minHeight).toBe(closed.height)
  })

  it('collapsedByDefault applies without an override and an override can expand it', () => {
    const defaultItems: NodeSchema['body'] = [
      section('adv', [widget('w')], { displayName: 'Advanced', collapsedByDefault: true }),
      output('x'),
    ]
    const closed = layoutNode(schemaOf(defaultItems), nodeData, defaultTokens, measure, widgetMeasure)
    expect(closed.rows.map((r) => r.kind)).toEqual(['section', 'ports'])
    const open = layoutNode(schemaOf(defaultItems), nodeData, defaultTokens, measure, widgetMeasure, {
      sectionOverrides: { adv: false },
    })
    expect(open.rows.map((r) => r.kind)).toEqual(['section', 'widget', 'ports'])
  })

  it('members of an UNDECLARED section render normally (schema bug, not a hole)', () => {
    const buggy: NodeSchema['body'] = [widget('w', { section: 'ghost' }), output('x')]
    const l = layoutNode(schemaOf(buggy), nodeData, defaultTokens, measure, widgetMeasure, {
      sectionOverrides: { ghost: true },
    })
    expect(l.rows.map((r) => r.kind)).toEqual(['widget', 'ports'])
  })

  it('collapsed sections count hidden MODIFIED widget values (derived, never stored)', () => {
    const tunable: NodeSchema['body'] = [
      section('adv', [
        widget('w', { widget: { widgetType: 'INT', options: {}, default: 20 } }),
        widget('v', { widget: { widgetType: 'INT', options: {}, default: 5 } }),
      ], { displayName: 'Advanced' }),
      output('x'),
    ]
    const withValues = (values: NodeData['values'], collapsed = true) =>
      layoutNode(
        schemaOf(tunable),
        { ...nodeData, values },
        defaultTokens,
        measure,
        widgetMeasure,
        collapsed ? { sectionOverrides: { adv: true } } : {},
      ).rows.find((r) => r.kind === 'section')!

    // Both widgets off-default: count 2. One: count 1.
    expect(withValues({ w: 99, v: 1 })).toMatchObject({ hiddenModified: 2 })
    expect(withValues({ w: 99 })).toMatchObject({ hiddenModified: 1 })
    // At defaults (explicit or absent keys): no indicator field at all.
    expect(withValues({ w: 20 })).not.toHaveProperty('hiddenModified')
    expect(withValues({})).not.toHaveProperty('hiddenModified')
    // Expanded: the widgets are visible, nothing is "hidden modified".
    expect(withValues({ w: 99, v: 1 }, false)).not.toHaveProperty('hiddenModified')
  })

  it('controller widgets never trip the hidden-modified indicator', () => {
    const items: NodeSchema['body'] = [
      section('adv', [
        widget('seed', {
          widget: { widgetType: 'INT', options: {}, default: 0, controller: 'after_generate' },
        }),
      ]),
      output('x'),
    ]
    const row = layoutNode(
      schemaOf(items),
      { ...nodeData, values: { seed: 123456 } },
      defaultTokens,
      measure,
      widgetMeasure,
      { sectionOverrides: { adv: true } },
    ).rows.find((r) => r.kind === 'section')!
    expect(row).not.toHaveProperty('hiddenModified')
  })

  it('hidden outputs are excluded from row pairing', () => {
    const outItems: NodeSchema['body'] = [
      input('a'),
      section('outs', [output('hidden1')]),
      output('visible'),
    ]
    const l = layoutNode(schemaOf(outItems), nodeData, defaultTokens, measure, widgetMeasure, {
      sectionOverrides: { outs: true },
    })
    const portRows = l.rows.filter((r) => r.kind === 'ports')
    expect(portRows).toHaveLength(1)
    expect(portRows[0]).toMatchObject({ input: { portId: 'a' }, output: { portId: 'visible' } })
  })
})

describe('v14 COMBO layout', () => {
  const comboWidget = (id: string, over: Partial<InputSpec> = {}): InputSpec =>
    input(id, { type: { kind: 'concrete', name: 'COMBO' }, widget: { widgetType: 'COMBO', options: { options: ['a', 'b'] } }, ...over })
  const comboOutput = (id: string): OutputSpec =>
    ({ kind: 'output', id, type: { kind: 'concrete', name: 'COMBO' } })

  it('preserves COMBO identity on widget pins, taps, and output slots', () => {
    const l = doLayout([comboWidget('forced', { forceInput: true }), comboWidget('backed'), comboOutput('choice')])
    expect(l.pins.filter((p) => ['forced', 'backed', 'choice'].includes(p.portId)).every((pin) => JSON.stringify(pin.type).includes('COMBO'))).toBe(true)
    expect(l.pins.find((p) => p.portId === 'backed' && p.direction === 'out')).toMatchObject({ widgetTap: true, type: { name: 'COMBO' } })
    expect(l.rows.find((r) => r.kind === 'ports' && r.output?.portId === 'choice')).toMatchObject({ output: { type: { name: 'COMBO' } } })
  })

  it("gives a field that is never sent to the run no output, and keeps its editor", () => {
    const l = doLayout([comboWidget('shaping', { socketless: true, sent: false }), comboWidget('picked', { socketless: true })])
    expect(l.pins.filter((p) => p.widgetTap === true).map((p) => p.portId)).toEqual(['picked'])
    expect(l.rows.filter((r) => r.kind === 'widget').map((r) => r.kind === 'widget' && r.inputId)).toEqual(['shaping', 'picked'])
  })

  it("draws a field's output on a choice's dropdown and on its chosen option's field", () => {
    const leaf = comboWidget('leaf')
    const schema = schemaOf([{ kind: 'choice', id: 'combo', required: true, shared: [], options: [{ key: 'a', rows: [leaf] }] }])
    const elaborated = elaborateInterface(schema, nodeData)
    const layout = layoutNode(schema, nodeData, defaultTokens, measure, widgetMeasure, { elaborated })
    const taps = layout.pins.filter((pin) => pin.widgetTap === true)
    expect(taps.map((pin) => pin.portId)).toEqual(['combo', 'combo.leaf'])
  })
})

describe('secret rows', () => {
  it.each(['SECRET', 'STRING'])('never gives secret names a pin, including folded taps with a %s widget', (widgetType) => {
    const key = input('key', {
      type: { kind: 'concrete', name: 'STRING' }, secret: true, socketless: true,
      widget: { widgetType, options: {}, default: 'caption-service' },
    })
    const ordinary = input('caption', {
      type: { kind: 'concrete', name: 'STRING' }, socketless: true,
      widget: { widgetType: 'STRING', options: {} },
    })
    const schema = schemaOf([{ kind: 'section', id: 'credentials', rows: [key, ordinary] }])
    for (const closed of [false, true]) {
      const layout = layoutNode(schema, nodeData, defaultTokens, measure, widgetMeasure, {
        sectionOverrides: { credentials: closed },
        connectedPorts: new Set(['tap:key', 'tap:caption']),
      })
      expect(layout.pins.filter((pin) => pin.portId === 'key')).toEqual([])
      expect(layout.pins.filter((pin) => pin.portId === 'caption')).toMatchObject([{ direction: 'out', widgetTap: true }])
      if (!closed) expect(layout.rows).toContainEqual(expect.objectContaining({ kind: 'widget', inputId: 'key' }))
    }
  })
})

describe('editors shown in the node', () => {
  const editorMeasure: WidgetMeasure = Object.assign((spec: WidgetSpec) =>
    spec.widgetType === 'WEBCAM' ? { viewId: 'core.webcam', rows: 1 }
      : spec.widgetType === 'AUDIO_RECORD' ? { viewId: 'core.audioRecord', rows: 1 }
        : widgetMeasure(spec), { representations: builtInWidgetLooks })
  const editor = (id: string, widgetType: string, options: Record<string, unknown> = {}) =>
    input(id, { type: { kind: 'concrete', name: widgetType }, widget: { widgetType, options } })
  const body = [editor('frame', 'WEBCAM'), editor('clip', 'AUDIO_RECORD', { unfolded: true }), widget('width'), widget('height')]
  const lay = (options: Parameters<typeof layoutNode>[5] = {}) =>
    layoutNode(schemaOf(body), nodeData, defaultTokens, measure, editorMeasure, options)
  const rowY = (layout: ReturnType<typeof lay>, id: string) =>
    layout.rows.find((row) => row.kind === 'widget' && row.inputId === id)!.y

  it('unfolds under its row, grows the node by its space and moves the rows below down', () => {
    const folded = lay({ editorUnfolded: { clip: false } })
    expect(folded.rows.some((row) => row.kind === 'editorSpace')).toBe(false)
    const open = lay({ editorUnfolded: { clip: false, frame: true } })
    const spaces = open.rows.filter((row) => row.kind === 'editorSpace')
    expect(spaces.map((row) => row.valueKey)).toEqual(['frame'])
    const space = spaces[0]!
    const frameRow = open.rows.find((row) => row.kind === 'widget' && row.inputId === 'frame')!
    expect(frameRow.kind === 'widget' && frameRow.unfolded).toBe(true)
    expect(space.y).toBeGreaterThanOrEqual(frameRow.y + frameRow.height)
    const grown = open.height - folded.height
    expect(grown).toBe(space.height)
    // Every row below starts under the space and moved down by its height.
    for (const id of ['clip', 'width', 'height']) {
      expect(rowY(open, id)).toBeGreaterThanOrEqual(space.y + space.height)
      expect(rowY(open, id) - rowY(folded, id)).toBe(grown)
    }
    expect(space.picture).toEqual({ top: canvasPaintTokens.node.editorSpace.pad, height: 180 })
  })

  it('starts as the declaration says and folds each editor on its own', () => {
    const fresh = lay()
    expect(fresh.rows.filter((row) => row.kind === 'editorSpace').map((row) => row.valueKey)).toEqual(['clip'])
    const both = lay({ editorUnfolded: { frame: true } })
    expect(both.rows.filter((row) => row.kind === 'editorSpace').map((row) => row.valueKey)).toEqual(['frame', 'clip'])
    const onlyFrame = lay({ editorUnfolded: { frame: true, clip: false } })
    expect(onlyFrame.rows.filter((row) => row.kind === 'editorSpace').map((row) => row.valueKey)).toEqual(['frame'])
  })

  it('starts a group member folded and keeps its fold with it when the members are reordered', () => {
    const schema = schemaOf([{
      kind: 'group', id: 'frames', displayName: 'Frames', reorderable: true,
      value: editor('frame', 'WEBCAM', { unfolded: true }), keys: { kind: 'numbered', prefix: 'frame', start: 0, pad: 0 },
      grows: 'button', minMembers: 0,
    }])
    // The member rows in order, each unfolded one followed by its space.
    const order = (members: string[], editorUnfolded?: Record<string, boolean>) =>
      layoutNode(schema, { ...nodeData, dynamic: { frames: { members, seq: 3 } } }, defaultTokens, measure, editorMeasure,
        editorUnfolded ? { editorUnfolded } : {})
        .rows.flatMap((row) => row.kind === 'editorSpace' ? [`space ${row.valueKey}`]
          : row.kind === 'widget' && row.viewId === 'core.webcam' ? [row.inputId] : [])
    expect(order(['frame0', 'frame1', 'frame2'])).toEqual(['frames.frame0', 'frames.frame1', 'frames.frame2'])
    expect(order(['frame0', 'frame1', 'frame2'], { 'frames.frame1': true }))
      .toEqual(['frames.frame0', 'frames.frame1', 'space frames.frame1', 'frames.frame2'])
    expect(order(['frame1', 'frame2', 'frame0'], { 'frames.frame1': true }))
      .toEqual(['frames.frame1', 'space frames.frame1', 'frames.frame2', 'frames.frame0'])
  })

  describe("a curve's histogram", () => {
    const curveMeasure: WidgetMeasure = Object.assign((spec: WidgetSpec) => spec.widgetType === 'CURVE' ? { viewId: 'core.curve', rows: 2 } : widgetMeasure(spec), { representations: builtInWidgetLooks })
    const histogram = (id: string) => input(id, { type: { kind: 'concrete', name: 'HISTOGRAM' }, optional: true })
    const tied = schemaOf([editor('curve', 'CURVE', { unfolded: true, histogram: 'bins' }), histogram('bins'), histogram('gamma')])
    const lay = (schema: NodeSchema, connected: string[], over: Parameters<typeof layoutNode>[5] = {}, node = nodeData) =>
      layoutNode(schema, node, defaultTokens, measure, curveMeasure, { connectedPorts: new Set(connected), ...over })
    const spaceOf = (layout: ReturnType<typeof lay>) => {
      const row = layout.rows.find((item) => item.kind === 'editorSpace')
      return row?.kind === 'editorSpace' ? row : undefined
    }
    const pinsOf = (layout: ReturnType<typeof lay>, id: string) =>
      layout.pins.filter((pin) => pin.portId === id && pin.direction === 'in').map((pin) => pin.y)

    it('leaves the same clearance below a member as beside it, folded or unfolded', () => {
      const schema = schemaOf([{
        kind: 'group', id: 'curves', member: [editor('curve', 'CURVE', { histogram: 'histogram' }), histogram('histogram')],
        keys: { kind: 'numbered', prefix: '', start: 1, pad: 0 }, grows: 'button', minMembers: 2,
      }])
      const node = { ...nodeData, dynamic: { curves: { members: ['1', '2'], seq: 2 } } }
      for (const unfolded of [false, true]) {
        const layout = lay(schema, [], { editorUnfolded: { 'curves.1.curve': unfolded } }, node)
        const box = layout.boxes!.find((item) => item.id === 'member:curves.1')!
        const row = layout.rows.find((item) => item.kind === (unfolded ? 'editorSpace' : 'widget') && item.valueKey === 'curves.1.curve')!
        if (row.kind !== 'widget' && row.kind !== 'editorSpace') throw new Error('Missing curve row')
        const left = row.inset - box.x - canvasPaintTokens.node.box.stroke
        const right = box.x + box.width - canvasPaintTokens.node.box.stroke - (layout.width - row.inset)
        const bottom = box.y + box.height - canvasPaintTokens.node.box.stroke -
          (row.y + row.height - defaultTokens.rowGeometry.fieldInsetY)
        expect({ left, right, bottom }, unfolded ? 'unfolded member' : 'folded member').toEqual({ left: 8, right: 8, bottom: 8 })
      }
    })

    it('removes the interpolation row and moves the histogram pin up for a fixed curve', () => {
      const fixed = schemaOf([editor('curve', 'CURVE', { unfolded: true, histogram: 'bins', interpolations: ['step'] }), histogram('bins'), histogram('gamma')])
      const normal = lay(tied, ['in:bins'])
      const restricted = lay(fixed, ['in:bins'])
      expect(normal.height - restricted.height).toBe(defaultTokens.rowHeight)
      expect(spaceOf(normal)!.height - spaceOf(restricted)!.height).toBe(defaultTokens.rowHeight)
      expect(pinsOf(normal, 'bins')[0]! - pinsOf(restricted, 'bins')[0]!).toBe(defaultTokens.rowHeight)
      expect(spaceOf(restricted)!.histogram).toEqual({ portId: 'bins', connected: true })
    })

    it('draws the input the curve names as a pin on a line inside its editor, wired or not', () => {
      const untied = schemaOf([editor('curve', 'CURVE', { unfolded: true }), histogram('histogram'), histogram('gamma')])
      for (const connected of [[], ['in:bins']]) {
        const layout = lay(tied, connected)
        const space = spaceOf(layout)!
        expect(space.histogram).toEqual({ portId: 'bins', connected: connected.length > 0 })
        // The named input has no row of its own; the other one keeps its row.
        expect(layout.rows.some((row) => row.kind === 'ports' && row.input?.portId === 'bins')).toBe(false)
        expect(layout.rows.some((row) => row.kind === 'ports' && row.input?.portId === 'gamma')).toBe(true)
        // The pin is on the histogram's line: the fifth control row, under the picture.
        const editorSpace = canvasPaintTokens.node.editorSpace
        expect(pinsOf(layout, 'bins')).toEqual([
          space.y + editorSpace.pad + 180 + editorSpace.gap + 4.5 * defaultTokens.rowHeight,
        ])
        // The line is one row more than a curve that declares no histogram.
        expect(space.height - spaceOf(lay(untied, connected))!.height).toBe(defaultTokens.rowHeight)
      }
      // No input is a curve's histogram by its id alone: a wired input called
      // histogram stays a row of its own and the curve has no line.
      const plain = lay(untied, ['in:histogram'])
      expect(spaceOf(plain)!.histogram).toBeUndefined()
      expect(plain.rows.some((row) => row.kind === 'ports' && row.input?.portId === 'histogram')).toBe(true)
    })

    it('uses the node default or saved override, but never hides a connected histogram', () => {
      const hidden = schemaOf([editor('curve', 'CURVE', { unfolded: true, histogram: 'bins', histogramVisible: false }), histogram('bins'), histogram('gamma')])
      const shown = spaceOf(lay(tied, []))!
      for (const [schema, histogramVisibility] of [
        [hidden, {}], [tied, { curve: false }],
      ] as const) {
        const layout = lay(schema, [], { histogramVisibility })
        expect(spaceOf(layout)!.histogram).toBeUndefined()
        expect(pinsOf(layout, 'bins')).toEqual([])
        expect(shown.height - spaceOf(layout)!.height).toBe(defaultTokens.rowHeight)
        const wired = lay(schema, ['in:bins'], { histogramVisibility })
        expect(spaceOf(wired)!.histogram).toEqual({ portId: 'bins', connected: true })
        expect(pinsOf(wired, 'bins')).toHaveLength(1)
        expect(pinsOf(lay(schema, [], { histogramVisibility, editorUnfolded: { curve: false } }), 'bins')).toEqual([])
      }
      expect(spaceOf(lay(hidden, [], { histogramVisibility: { curve: true } }))!.histogram).toEqual({ portId: 'bins', connected: false })
    })

    it("shows the pin on the folded curve's row only while it has a wire", () => {
      const folded = { editorUnfolded: { curve: false } }
      expect(pinsOf(lay(tied, [], folded), 'bins')).toEqual([])
      const layout = lay(tied, ['in:bins'], folded)
      const row = layout.rows.find((item) => item.kind === 'widget' && item.inputId === 'curve')!
      const [curvePin] = pinsOf(layout, 'curve')
      const [histogramPin] = pinsOf(layout, 'bins')
      // Both pins press together around the row's middle.
      expect(curvePin! + histogramPin!).toBe(2 * (row.y + defaultTokens.rowHeight / 2))
      expect(histogramPin! - curvePin!).toBe(canvasPaintTokens.node.box.clusterPitch.two)
    })

    it('gives each curve of a group its own pin', () => {
      const schema = schemaOf([{
        kind: 'group', id: 'curves', member: [editor('curve', 'CURVE', { unfolded: true, histogram: 'histogram' }), histogram('histogram')],
        keys: { kind: 'numbered', prefix: '', start: 1, pad: 0 }, grows: 'button', minMembers: 2,
      }])
      const node = { ...nodeData, dynamic: { curves: { members: ['1', '2'], seq: 2 } } }
      const unfolded = { editorUnfolded: { 'curves.1.curve': true, 'curves.2.curve': true } }
      const layout = lay(schema, ['in:curves.2.histogram'], unfolded, node)
      const spaces = layout.rows.filter((row) => row.kind === 'editorSpace')
      expect(spaces.map((row) => row.kind === 'editorSpace' ? row.histogram : undefined)).toEqual([
        { portId: 'curves.1.histogram', connected: false },
        { portId: 'curves.2.histogram', connected: true },
      ])
      const [first] = pinsOf(layout, 'curves.1.histogram')
      const [second] = pinsOf(layout, 'curves.2.histogram')
      expect(first).toBeGreaterThan(spaces[0]!.y)
      expect(first).toBeLessThan(spaces[0]!.y + spaces[0]!.height)
      expect(second).toBeGreaterThan(spaces[1]!.y)
      expect(second).toBeLessThan(spaces[1]!.y + spaces[1]!.height)
    })
  })

  it('keeps a dragged picture height within its limits', () => {
    const picture = (stored: number) => {
      const space = lay({ editorUnfolded: { frame: true, clip: false }, pictureHeights: { frame: stored } })
        .rows.find((row) => row.kind === 'editorSpace')!
      return space.kind === 'editorSpace' ? space.picture!.height : undefined
    }
    const { pictureMin, pictureMax } = canvasPaintTokens.node.editorSpace
    expect(picture(240)).toBe(240)
    expect(picture(1)).toBe(pictureMin)
    expect(picture(99_999)).toBe(pictureMax)
  })

  it('paints a picture while its edge is dragged where the stored height puts it', () => {
    const open = lay({ editorUnfolded: { frame: true, clip: false } })
    for (const height of [300, 1]) {
      const stored = lay({ editorUnfolded: { frame: true, clip: false }, pictureHeights: { frame: height } })
      const dragged = projectPictureHeight(open, 'frame', height)
      expect(dragged.height).toBe(stored.height)
      expect(dragged.rows.map((row) => [row.kind, row.y, row.height])).toEqual(stored.rows.map((row) => [row.kind, row.y, row.height]))
      expect(dragged.pins.map((pin) => pin.y)).toEqual(stored.pins.map((pin) => pin.y))
    }
  })
})

describe('editor rows', () => {
  const viewport: NodeSchema['body'][number] = {
    kind: 'editor', id: 'viewport',
    widget: { widgetType: 'LOAD_3D', options: {}, writes: { state: 'view_state' }, reads: { width: 'width', model: 'model', color: 'mode.tint' } },
  }
  const memberRows: NodeSchema['body'] = [
    widget('width'),
    { kind: 'state', id: 'view_state', type: { kind: 'concrete', name: 'LOAD_3D' }, partOfRun: true },
    viewport,
    widget('height'),
  ]
  const schema = schemaOf([
    input('model'),
    {
      kind: 'choice', id: 'mode', required: true, shared: [], options: [
        { key: 'plain', rows: [] },
        { key: 'tinted', rows: [widget('tint')] },
      ],
    },
    {
      kind: 'group', id: 'views', member: memberRows,
      keys: { kind: 'numbered', prefix: 'view', start: 1, pad: 0 }, grows: 'button', minMembers: 0,
    },
  ])
  const node: NodeData = {
    ...nodeData,
    values: { 'views.view2.view_state': { camera: 'stored' } },
    dynamic: { mode: { selected: 'plain' }, views: { members: ['view2'], seq: 2 } },
  }

  it('draws the editor where its member writes it, with no label and no pin, and hands it the rows its names reach', () => {
    const editor = elaborateInterface(schema, node).items.find((item) => item.kind === 'editor')!
    // The member's own rows resolve inside the member; `model` reaches the node's top scope;
    // `mode.tint` sits under an option that is not chosen, so that part is absent.
    expect(editor.parts).toEqual({
      writes: { state: 'views.view2.view_state' },
      reads: { width: 'views.view2.width', model: 'model' },
    })
    const layout = layoutNode(schema, node, defaultTokens, measure, widgetMeasure)
    const widgets = layout.rows.filter((row) => row.kind === 'widget')
    expect(widgets.map((row) => row.inputId)).toEqual(['mode', 'views.view2.width', 'views.view2.viewport', 'views.view2.height'])
    const row = widgets[2]!
    expect(row).toMatchObject({ label: '', editor: true, derivedValue: { camera: 'stored' }, parts: editor.parts })
    expect(row.height).toBe(defaultTokens.rowHeight)
    expect(layout.pins.some((pin) => pin.portId === 'views.view2.viewport')).toBe(false)
  })

  it('draws no editor row under an option that is not chosen', () => {
    const optional = schemaOf([{
      kind: 'choice', id: 'mode', required: true, shared: [], options: [
        { key: 'plain', rows: [widget('width')] },
        { key: 'framed', rows: [{ kind: 'editor', id: 'frame', widget: { widgetType: 'LOAD_3D', options: {}, reads: { width: 'width' } } }] },
      ],
    }])
    const plain = { ...nodeData, dynamic: { mode: { selected: 'plain' } } }
    expect(layoutNode(optional, plain, defaultTokens, measure, widgetMeasure).rows.some((row) => row.kind === 'widget' && row.editor === true)).toBe(false)
    const framed = { ...nodeData, dynamic: { mode: { selected: 'framed' } } }
    expect(layoutNode(optional, framed, defaultTokens, measure, widgetMeasure).rows.filter((row) => row.kind === 'widget' && row.editor === true)
      .map((row) => row.kind === 'widget' ? row.inputId : '')).toEqual(['mode.frame'])
  })
})
