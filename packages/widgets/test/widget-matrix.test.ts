import { describe, expect, it } from 'vitest'
import { effectiveWidgetDefault, registerCatalog, t, type CompactState, type Json, type SceneBuilder, type WidgetSpec } from '@dinkster/core'
import { createWidgetRegistry, registerCoreWidgets, widgetRegistrationDoors } from '../src/index.js'

registerCatalog('en', { 'widgetSummary.lines': '{count} lines' })

const asset = { digest: `blake3:${'a'.repeat(64)}`, name: 'cat.png', size: 12, mediaType: 'image/png', virtualPath: 'input/cat.png' }

const cases: Array<{
  type: string
  options: Record<string, unknown>
  explicit: Json
  intrinsic: Json | undefined
  invalid: unknown
  invalidCode?: string
  view: string
}> = [
  { type: 'INT', options: { min: 2, max: 9 }, explicit: 5, intrinsic: 2, invalid: 10, invalidCode: 'widget.INT.aboveMax', view: 'core.number' },
  { type: 'FLOAT', options: { min: 0.5, max: 2 }, explicit: 1.25, intrinsic: 0.5, invalid: -1, invalidCode: 'widget.FLOAT.belowMin', view: 'core.number' },
  { type: 'STRING', options: {}, explicit: 'hello', intrinsic: '', invalid: 3, view: 'core.line' },
  { type: 'MARKDOWN', options: {}, explicit: '## Heading\n\n**bold**', intrinsic: '', invalid: 3, view: 'core.markdown' },
  { type: 'BOOLEAN', options: {}, explicit: true, intrinsic: false, invalid: 'true', view: 'core.toggle' },
  { type: 'COMBO', options: { options: ['euler', 'ddim'] }, explicit: 'ddim', intrinsic: 'euler', invalid: 'unknown', invalidCode: 'widget.COMBO.unknownOption', view: 'core.select' },
  { type: 'MULTI_COMBO', options: { options: ['euler', 'ddim'] }, explicit: ['ddim', 'euler', 'ddim'], intrinsic: [], invalid: ['unknown'], invalidCode: 'widget.MULTI_COMBO.unknownOption', view: 'core.multiSelect' },
  { type: 'COLOR', options: {}, explicit: '#12345678', intrinsic: '#ffffff', invalid: 42, view: 'core.color' },
  { type: 'CURVE', options: {}, explicit: { interpolation: 'linear', points: [{ position: 0, value: 0 }, { position: 1, value: 1 }] }, intrinsic: { interpolation: 'monotone_cubic', points: [{ position: 0, value: 0 }, { position: 1, value: 1 }] }, invalid: { points: [{ position: 1, value: 0 }, { position: 1, value: 1 }] }, view: 'core.curve' },
  { type: 'COMPOSITOR', options: {}, explicit: { version: 2, documentDigest: `blake3:${'a'.repeat(64)}`, commands: [{ op: 'layer', id: 'layer-0', changes: { visible: false } }] }, intrinsic: { version: 2, documentDigest: null, commands: [] }, invalid: { version: 2, documentDigest: 'bad', commands: [] }, view: 'core.compositor' },
  { type: 'ASSET', options: {}, explicit: asset, intrinsic: undefined, invalid: { ...asset, size: -1 }, view: 'core.asset' },
  { type: 'AUDIO_RECORD', options: {}, explicit: { ...asset, name: 'recording.webm', mediaType: 'audio/webm' }, intrinsic: undefined, invalid: asset, view: 'core.audioRecord' },
  { type: 'WEBCAM', options: {}, explicit: asset, intrinsic: undefined, invalid: { ...asset, mediaType: 'audio/webm' }, view: 'core.webcam' },
  { type: 'MOUNT', options: {}, explicit: 'archive', intrinsic: null, invalid: 'Invalid/Mount', invalidCode: 'widget.MOUNT.invalid', view: 'core.mount' },
  { type: 'LOAD_3D', options: {}, explicit: { image: asset, mask: '', camera_info: { fov: 53 } }, intrinsic: undefined, invalid: [], view: 'core.load3d' },
]

const registry = createWidgetRegistry()
const registeredFamilies: string[] = []
const doors = widgetRegistrationDoors(registry)
registerCoreWidgets({
  ...doors,
  widgetKind(id, kind) {
    registeredFamilies.push(kind.type)
    return doors.widgetKind(id, kind)
  },
})

describe('registered widget disposition inventory', () => {
  it('admits only structured relative save targets and copies schema defaults', () => {
    const kind = registry.kind('SAVE_TARGET')!
    const initial = { mount: '0-renders', prefix: 'nested/frame' }
    const projectDefault = { prefix: 'nested/frame' }
    expect(kind.valueSchema.validate(initial)).toBe(true)
    expect(kind.valueSchema.validate(projectDefault)).toBe(true)
    expect(kind.valueSchema.validate(null)).toBe(true)
    for (const declared of [initial, projectDefault]) {
      expect(kind.defaultValue({ widgetType: 'SAVE_TARGET', options: {}, default: declared })).toEqual(declared)
      expect(kind.defaultValue({ widgetType: 'SAVE_TARGET', options: {}, default: declared })).not.toBe(declared)
    }
    // Project default has one spelling: the mount key left out.
    for (const value of [
      'output/frame', {}, { ...initial, extra: true }, { ...initial, mount: 'bad_mount' },
      { ...initial, mount: '/tmp' }, { ...initial, prefix: '/absolute' },
      { ...initial, prefix: 'a//b' }, { ...initial, prefix: 'a/../b' }, { ...initial, prefix: 'a\\b' },
      { mount: null, prefix: 'nested/frame' }, { mount: '', prefix: 'nested/frame' }, { prefix: '' }, { prefix: 'a/../b' },
    ]) expect(kind.valueSchema.validate(value)).toBe(false)
  })

  it('shows the current place name without exposing the stored mount id', () => {
    const view = registry.viewsFor('MOUNT').find((entry) => entry.id === 'core.mount')!
    const drawn = (names?: Record<string, string>) => {
      let run: string | undefined
      view.drawCompact({ rect: () => {}, hitRegion: () => {}, text: (_x, _y, text, style) => {
        if (style['role'] === 'widgetValue') run = text
      } }, 'p-123', { widgetType: 'MOUNT', options: {} }, { focused: false, connected: false, readonly: false,
        hostFacts: names ? { SAVE_TARGET: { ready: Object.keys(names), names } } : {} })
      return run
    }
    expect(drawn()).toBe(t('mountWidget.loading'))
    expect(drawn({ 'p-123': 'Portraits' })).toBe('Portraits')
    expect(drawn({})).toBe(t('mountWidget.notAvailable'))
  })

  it('draws a closed save target with the mount Project default means here and a missing mount struck through', () => {
    const view = registry.viewsFor('SAVE_TARGET').find((entry) => entry.id === 'core.saveTarget')!
    const spec: WidgetSpec = { widgetType: 'SAVE_TARGET', options: {}, default: { prefix: 'ComfyUI' } }
    const drawn = (value: Json, hostFacts?: Readonly<Record<string, Json>>) => {
      let style: Readonly<Record<string, unknown>> | undefined
      let run: string | undefined
      view.drawCompact({ rect: () => {}, hitRegion: () => {}, text: (_x, _y, text, textStyle) => {
        if (textStyle['role'] === 'widgetValue') { run = text; style = textStyle }
      } }, value, spec, { focused: false, connected: false, readonly: false, ...(hostFacts === undefined ? {} : { hostFacts }) })
      return { run, parts: style?.['parts'] }
    }
    const facts = { SAVE_TARGET: { projectMount: 'output', ready: ['output', 'archive'], names: { output: 'Film output', archive: 'Archive', usb1: 'USB folder' } } }
    expect(drawn({ prefix: 'renders/portrait' }, facts)).toEqual({ run: 'Film output/renders/portrait', parts: [{ text: 'Film output', look: 'resolved' }, { text: '/renders/portrait' }] })
    expect(drawn({ mount: 'archive', prefix: 'renders/portrait' }, facts)).toEqual({ run: 'Archive/renders/portrait', parts: undefined })
    // A stored mount this machine lacks shows as stored, in the warning colour, with no fallback after it.
    expect(drawn({ mount: 'usb1', prefix: 'renders/portrait' }, facts)).toEqual({
      run: 'USB folder/renders/portrait', parts: [{ text: 'USB folder/renders/portrait', look: 'warning' }],
    })
    // Without the mounts, keep loading rather than exposing stored identifiers.
    expect(drawn({ mount: 'usb1', prefix: 'renders/portrait' })).toEqual({ run: `${t('mountWidget.loading')}/renders/portrait`, parts: undefined })
    expect(drawn({ prefix: 'renders/portrait' }).parts).toEqual([{ text: t('mountWidget.loading'), look: 'resolved' }, { text: '/renders/portrait' }])
    // An empty target reads as Project default with the declared name.
    expect(drawn(null, facts).run).toBe('Film output/ComfyUI')
    // The host's names apply to ready and unavailable destinations.
    const named = { SAVE_TARGET: { ...facts.SAVE_TARGET, names: { output: 'Outputs', archive: 'Archive' } } }
    expect(drawn({ mount: 'archive', prefix: 'renders/portrait' }, named).run).toBe('Archive/renders/portrait')
    expect(drawn({ prefix: 'renders/portrait' }, named).run).toBe('Outputs/renders/portrait')
    expect(drawn({ mount: 'models-checkpoint', prefix: 'renders/portrait' }, named).parts).toEqual([
      { text: `${t('mountWidget.notAvailable')}/renders/portrait`, look: 'warning' }])
    // A missing mount still names the unavailable destination instead of suggesting a root path.
    const noDefault = { SAVE_TARGET: { ready: ['output', 'archive'] } }
    expect(drawn({ prefix: 'renders/portrait' }, noDefault).parts).toEqual([{ text: t('saveTargetWidget.noOutputMount'), look: 'resolved' }, { text: '/renders/portrait' }])
    expect(drawn({ mount: 'usb1', prefix: 'renders/portrait' }, noDefault).parts).toEqual([{ text: `${t('mountWidget.notAvailable')}/renders/portrait`, look: 'warning' }])
  })

  it('validates list elements and keeps display and submission defaults aligned', () => {
    for (const [widgetType, values] of [
      ['STRING', ['red', 'blue']], ['INT', [-7, '18446744073709551615']], ['FLOAT', [0.125, -3.75]],
    ] as const) {
      const spec: WidgetSpec = { widgetType: 'LIST', options: {}, element: { widgetType, options: {} }, default: values }
      const kind = registry.kind('LIST')!
      expect(kind.defaultValue(spec)).toEqual(values)
      expect(effectiveWidgetDefault(spec)).toEqual(values)
      expect(kind.validate([...values], spec)).toEqual([])
      expect(kind.validate([[values[0]]], spec).some((diagnostic) => diagnostic.severity === 'error')).toBe(true)
      expect(kind.defaultView(spec)).toBe('core.list')
      expect(kind.defaultValue({ ...spec, default: values[0] })).toEqual([])
      expect(effectiveWidgetDefault({ ...spec, default: values[0] })).toEqual([])
    }
  })

})

const specOf = (entry: typeof cases[number], withDefault = false): WidgetSpec => ({
  widgetType: entry.type,
  options: entry.options,
  ...(withDefault ? { default: entry.explicit } : {}),
})

describe.each(cases)('$type widget kind matrix', (entry) => {

  it('accepts its value and rejects or diagnoses malformed values', () => {
    const kind = registry.kind(entry.type)!
    const spec = specOf(entry)
    expect(kind.valueSchema.validate(entry.explicit), 'valid value schema').toBe(true)
    if (entry.invalidCode) {
      if (kind.valueSchema.validate(entry.invalid)) {
        expect(kind.validate(entry.invalid as never, spec).map((d) => d.code)).toContain(entry.invalidCode)
      } else {
        expect(kind.valueSchema.validate(entry.invalid)).toBe(false)
      }
    } else {
      // STRING, BOOLEAN, and ASSET reject wrong shapes in valueSchema; their
      // semantic validator is intentionally inapplicable after shape failure.
      expect(kind.valueSchema.validate(entry.invalid)).toBe(false)
    }
  })
})

describe('STRING and COMBO variants', () => {
  it('selects both STRING views from the multiline hint', () => {
    const kind = registry.kind('STRING')!
    expect(kind.defaultView({ widgetType: 'STRING', options: {} })).toBe('core.line')
    expect(kind.defaultView({ widgetType: 'STRING', options: { multiline: true } })).toBe('core.text')
  })

  it.each([
    ['remote', { widgetType: 'COMBO', options: {}, remote: { route: '/models' } }, undefined],
    // Static options alongside a remote route ARE local truth: the widget
    // displays the first static option, so compile uses it too.
    ['static plus remote', { widgetType: 'COMBO', options: { options: ['cached'] }, remote: { route: '/models' } }, 'cached'],
    ['empty static', { widgetType: 'COMBO', options: { options: [] } }, undefined],
  ] as const)('%s COMBO compile-time intrinsic value matches its display', (_name, comboSpec, expected) => {
    expect(effectiveWidgetDefault(comboSpec)).toBe(expected)
    const found = registry.kind('COMBO')!.validate('server-value', comboSpec)
    // v13 out-of-vocabulary severity split: no local vocabulary at all
    // (remote-only) accepts anything; a static snapshot beside a remote
    // route is a startup-frozen, possibly stale authority (warning); a
    // static-only list is the WHOLE vocabulary (error).
    if (!('remote' in comboSpec)) {
      expect(found.map((d) => [d.code, d.severity])).toContainEqual(['widget.COMBO.unknownOption', 'error'])
    } else if ('options' in comboSpec.options && Array.isArray(comboSpec.options.options)) {
      expect(found.map((d) => [d.code, d.severity])).toContainEqual(['widget.COMBO.unknownOption', 'warning'])
    } else {
      expect(found).toEqual([])
    }
  })
})

// ---------------------------------------------------------------------------
// Compact display: the REAL registered views draw through a recording
// SceneBuilder, so a per-kind display regression (COLOR losing its swatch,
// ASSET no longer naming the file, MOUNT losing its default label) fails
// here - not just in a fake-view plumbing test.
// ---------------------------------------------------------------------------

function recordingBuilder() {
  const texts: Array<{ run: string; style: Readonly<Record<string, unknown>> }> = []
  const rects: Array<{ style: Readonly<Record<string, unknown>> }> = []
  const actions: string[] = []
  const builder: SceneBuilder = {
    rect: (_x, _y, _w, _h, style) => void rects.push({ style }),
    text: (_x, _y, run, style) => void texts.push({ run, style }),
    hitRegion: (_x, _y, _w, _h, action) => void actions.push(action),
  }
  return { builder, texts, rects, actions }
}

const editable: CompactState = { focused: false, connected: false, readonly: false }
const readonly: CompactState = { focused: false, connected: true, readonly: true }

const displayed = (texts: Array<{ run: string; style: Readonly<Record<string, unknown>> }>): string[] =>
  texts.filter((t) => t.style['role'] === 'widgetValue').map((t) => t.run)

describe('compact display through the real registered views', () => {
  const draw = (viewId: string, widgetType: string, value: Json, options: Record<string, unknown> = {}, state: CompactState = editable) => {
    const view = registry.viewsFor(widgetType).find((candidate) => candidate.id === viewId)!
    const rec = recordingBuilder()
    view.drawCompact(rec.builder, value as never, { widgetType, options }, state)
    return rec
  }

  it.each([
    ['core.number', 'INT', 7, {}, '7'],
    ['core.number', 'FLOAT', 1.25, {}, '1.25'],
    ['core.line', 'STRING', 'hello', {}, 'hello'],
    ['core.markdown', 'MARKDOWN', '## Heading\nsecond line', {}, '## Heading (2 lines)'],
    ['core.text', 'STRING', 'first\nsecond', {}, ['first', 'second']],
    ['core.toggle', 'BOOLEAN', true, {}, 'true'],
    ['core.toggle', 'BOOLEAN', true, { labelOn: 'Enabled' }, 'Enabled'],
    ['core.select', 'COMBO', 'euler', { options: ['euler', 'ddim'] }, 'euler'],
    ['core.multiSelect', 'MULTI_COMBO', ['ddim', 'euler', 'ddim'], { options: ['euler', 'ddim'] }, 'ddim, euler, ddim'],
    ['core.compositor', 'COMPOSITOR', { version: 2, documentDigest: `blake3:${'a'.repeat(64)}`, commands: [{ op: 'layer' }] }, {}, '1 document edit'],
    ['core.compositor', 'COMPOSITOR', { version: 2, documentDigest: null, commands: [] }, {}, 'Run to load layers'],
    ['core.list', 'LIST', [1, 'two', { three: 3 }], {}, '1, two, {"three":3}'],
    ['core.list', 'LIST', [], {}, 'Empty'],
    ['core.asset', 'ASSET', asset, {}, 'cat.png'],
    ['core.asset', 'ASSET', null, {}, ''],
    // Multi-select values keep every name; the painter fits them in the row.
    ['core.asset', 'ASSET', [asset], {}, 'cat.png'],
    ['core.asset', 'ASSET', [asset, { ...asset, name: 'dog.png' }], {}, 'cat.png, dog.png'],
    ['core.asset', 'ASSET', [], { accept: ['video/mp4'] }, ''],
  ] as const)('%s (%s) displays %j as %j', (viewId, widgetType, value, options, expected) => {
    const rec = draw(viewId, widgetType, value as Json, options as Record<string, unknown>)
    expect(displayed(rec.texts)).toEqual(Array.isArray(expected) ? expected : [expected])
    expect(rec.actions).toEqual(viewId === 'core.compositor' ? [] : ['widget.edit'])
  })

  it('shows list elements at field precision without changing stored values', () => {
    const view = registry.viewsFor('LIST').find((candidate) => candidate.id === 'core.list')!
    const rec = recordingBuilder()
    const values = [0.5019607843137255, 1, -0.0000102, 0.1 + 0.2]
    view.drawCompact(rec.builder, values, {
      widgetType: 'LIST', options: {}, element: { widgetType: 'FLOAT', options: { step: 0.1 } },
    }, editable)
    expect(displayed(rec.texts)).toEqual(['0.501961, 1.0, -0.00001, 0.3'])
    expect(values).toEqual([0.5019607843137255, 1, -0.0000102, 0.30000000000000004])
  })

  it('marks only the empty ASSET compact value as a placeholder', () => {
    const empty = draw('core.asset', 'ASSET', null)
    expect(empty.texts.find((text) => text.run === '')?.style['placeholder']).toBe(true)
    const populated = draw('core.asset', 'ASSET', asset)
    expect(populated.texts.find((text) => text.run === 'cat.png')?.style['placeholder']).toBeUndefined()
    const sameName = draw('core.asset', 'ASSET', { ...asset, name: 'Choose file' })
    expect(sameName.texts.find((text) => text.run === 'Choose file')?.style['placeholder']).toBeUndefined()
  })

  it('leaves an empty model asset blank, whatever it accepts', () => {
    const view = registry.viewsFor('ASSET').find((candidate) => candidate.id === 'core.asset')!
    const rec = recordingBuilder()
    view.drawCompact(rec.builder, null, { widgetType: 'ASSET', kind: 'model/checkpoint', options: { accept: ['image/png'] } }, editable)
    expect(displayed(rec.texts)).toEqual([''])
  })

  it('leaves an empty multiline STRING blank without changing populated lines', () => {
    const empty = draw('core.text', 'STRING', '', { multiline: true, display_name: 'prompt' })
    expect(displayed(empty.texts)).toEqual([''])
    expect(empty.texts[0]?.style['placeholder']).toBeUndefined()

    const populated = draw('core.text', 'STRING', 'prompt', { multiline: true, display_name: 'prompt' })
    expect(displayed(populated.texts)).toEqual(['prompt'])
    expect(populated.texts[0]?.style['placeholder']).toBeUndefined()
  })

  it.each([
    ['core.number', 'INT', 7, {}],
    ['core.line', 'STRING', 'hello', {}],
    ['core.select', 'COMBO', 'euler', { options: ['euler'] }],
    ['core.color', 'COLOR', '#123456', {}],
    ['core.compositor', 'COMPOSITOR', { version: 2, documentDigest: null, commands: [] }, {}],
    ['core.asset', 'ASSET', asset, {}],
    ['core.audioRecord', 'AUDIO_RECORD', null, {}],
    ['core.webcam', 'WEBCAM', null, {}],
    ['core.toggle', 'BOOLEAN', false, {}],
    ['core.text', 'STRING', 'x', {}],
  ] as const)('%s registers NO hit region when read-only (connected row)', (viewId, widgetType, value, options) => {
    const rec = draw(viewId, widgetType, value as Json, options as Record<string, unknown>, readonly)
    expect(rec.actions).toEqual([])
  })
})
