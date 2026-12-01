/**
 * Widget registry + core kinds. Everything goes through the public
 * contract; these tests double as its first consumer alongside the canvas.
 */
import { describe, expect, it } from 'vitest'
import { createHostUiProviderContextV1, decodeHostUiContributionV1, effectiveWidgetDefault, formatWidgetValue, registerCatalog, resolveWidgetRepresentation, widgetRepresentationChoices, type PreviewRenderer, type SceneBuilder, type WidgetSpec } from '@dinkster/core'
import { colorFieldDraft, createWidgetRegistry, formatCompactFloat, hexToHsv, hsvToHex, hsvToRgb, pickedColor, pickedRgba, registerCoreWidgets, resolveColorText, rgbToHsv, numberFieldFacts, widgetRegistrationDoors, workflowSwatches } from '../src/index.js'
import english from '../../app/src/locales/en.json'

registerCatalog('en', english)

const spec = (widgetType: string, options: Record<string, unknown> = {}, dflt?: unknown): WidgetSpec => ({
  widgetType,
  options,
  ...(dflt !== undefined ? { default: dflt } : {}),
})

function registry() {
  const r = createWidgetRegistry()
  registerCoreWidgets(widgetRegistrationDoors(r))
  return r
}

/** Records emitted primitives for assertion. */
function recordingBuilder() {
  const ops: { op: string; args: unknown[] }[] = []
  const builder: SceneBuilder = {
    rect: (...args) => void ops.push({ op: 'rect', args }),
    text: (...args) => void ops.push({ op: 'text', args }),
    hitRegion: (...args) => void ops.push({ op: 'hitRegion', args }),
  }
  return { ops, builder }
}

describe('BOUNDING_BOX values', () => {
  it('registers pixel regions without accepting invalid crop dimensions', () => {
    const r = registry()
    const kind = r.kind('BOUNDING_BOX')!
    const declaration = spec('BOUNDING_BOX', {}, { x: 3, y: 7, width: 91, height: 23 })
    expect(kind.defaultValue(declaration)).toEqual({ x: 3, y: 7, width: 91, height: 23 })
    expect(kind.validate({ x: 3, y: 7, width: 91, height: 23 }, declaration)).toEqual([])
    for (const value of [null, {}, { x: 0, y: 0, width: Infinity, height: 1 }]) expect(kind.valueSchema.validate(value)).toBe(false)
    for (const value of [
      { x: -1, y: 0, width: 1, height: 1 },
      { x: 0, y: 0.5, width: 1, height: 1 },
      { x: 0, y: 0, width: 0, height: 1 },
      { x: 0, y: 0, width: 1, height: -1 },
    ]) expect(kind.validate(value, declaration)).not.toEqual([])
    expect(r.viewsFor('BOUNDING_BOX').map((view) => view.id)).toContain('core.boundingBox')
  })
})

describe('BUTTON actions', () => {
  it('registers a stateless kind and a readonly-aware view with an expanded command', () => {
    const r = registry()
    const s = spec('BUTTON', { display_name: 'Capture frame', command: 'fixture.capture' })
    const kind = r.kind('BUTTON')!
    expect(kind.defaultValue(s)).toBeNull()
    expect(kind.valueSchema.validate(null)).toBe(true)
    expect(kind.valueSchema.validate(true)).toBe(false)
    const view = r.viewsFor('BUTTON').find((item) => item.id === kind.defaultView(s))!
    const { builder, ops } = recordingBuilder()
    view.drawCompact(builder, null, s, { focused: false, connected: false, readonly: false })
    expect(ops.find((op) => op.op === 'text')?.args).toEqual([0, 0, 'Capture frame', { role: 'widgetValue', width: 1 }])
    expect(ops.filter((op) => op.op === 'hitRegion')).toHaveLength(1)
    ops.length = 0
    view.drawCompact(builder, null, s, { focused: false, connected: false, readonly: true })
    expect(ops.filter((op) => op.op === 'hitRegion')).toHaveLength(0)
    const target = { kind: 'input', graphId: 'g', nodeId: 'n', inputId: 'capture' }
    const data = { value: null, widget: { type: 'BUTTON', options: { display_name: 'Capture frame', command: 'fixture.capture' } }, target }
    const decoded = decodeHostUiContributionV1(view.editorUi!(createHostUiProviderContextV1('widget-editor', data)))
    expect(decoded.diagnostics).toEqual([])
    expect(decoded.contribution?.root).toMatchObject({ kind: 'action', label: 'Capture frame', command: 'fixture.capture', payload: { value: null, target }, disabled: false })
    expect(data.value).toBeNull()
  })
})

describe('color conversion', () => {
  it('round-trips representative RGB colors through HSV', () => {
    for (const rgb of [[0, 0, 0], [255, 255, 255], [255, 0, 0], [17, 34, 51], [12, 200, 91]]) {
      const hsv = rgbToHsv(rgb[0]!, rgb[1]!, rgb[2]!)
      expect(hsvToRgb(hsv.h, hsv.s, hsv.v)).toEqual({ r: rgb[0], g: rgb[1], b: rgb[2] })
    }
  })

  it('syncs supported hex forms and preserves an alpha pair verbatim', () => {
    expect(hexToHsv('#123')).toEqual(rgbToHsv(17, 34, 51))
    const hsv = hexToHsv('#11223344')!
    expect(hsvToHex(hsv.h, 1, 1, '#11223344')).toMatch(/^#[0-9a-f]{6}44$/)
    expect(hsvToHex(hsv.h, hsv.s, hsv.v, '#112233AA')).toBe('#112233AA')
    expect(hexToHsv('#invalid')).toBeUndefined()
  })

  it('FR-7 non-finite and out-of-range components clamp to well-formed colors', () => {
    // Pointer math against a zero-width element yields NaN; the conversions
    // must never mint '#NaNNaNNaN' or negative channels into document state.
    expect(hsvToHex(Number.NaN, Number.NaN, Number.NaN)).toBe('#000000')
    expect(hsvToHex(0, 2, 1)).toBe('#ff0000') // s clamps to 1
    expect(hsvToHex(0, -1, 0.5)).toMatch(/^#[0-9a-f]{6}$/) // s clamps to 0 (grey)
    expect(hsvToRgb(Number.POSITIVE_INFINITY, 1, 1)).toEqual({ r: 255, g: 0, b: 0 }) // hue -> 0
    const hsv = rgbToHsv(Number.NaN, -20, 999)
    expect(hsv.h).toBeGreaterThanOrEqual(0)
    expect(hsv.s).toBeGreaterThanOrEqual(0)
    expect(hsv.s).toBeLessThanOrEqual(1)
    expect(hsv.v).toBeLessThanOrEqual(1)
  })
})

describe('typed color text', () => {
  const code = (text: string, withOpacity = false) => {
    const result = resolveColorText(text, withOpacity)
    return result.kind === 'color' ? result.code : undefined
  }

  it('reads hex with or without #, names, rgb() and bare RGB as one lower-case code', () => {
    for (const text of ['36c', '#36c', '3366cc', '#3366CC', 'rgb(51, 102, 204)', 'RGB(51 102 204)', '51, 102, 204', '51 102 204', '  #3366cc  '])
      expect(code(text), text).toBe('#3366cc')
    expect(code('teal')).toBe('#008080')
    expect(code('RebeccaPurple')).toBe('#663399')
    expect(code('rgb(12, 200, 91)')).toBe('#0cc85b')
  })

  it('rejects text that is not a color here instead of coercing it', () => {
    for (const text of ['', '   ', 'cc6x', '#3366', '#3366c', '#3366cc8', 'currentColor', 'transparent', 'hsl(0 100% 50%)', 'var(--accent)', 'color(srgb 1 0 0)',
      'rgb(256, 0, 0)', 'rgb(-1, 0, 0)', 'rgb(1.5, 0, 0)', 'rgb(51, 102)', 'rgb(51, 102, 204, 0.5)', '51, 102', 'rgba(51, 102, 204, 1.5)', 'rgba(51, 102, 204, 50%)'])
      expect(resolveColorText(text, true), text).toEqual({ kind: 'invalid' })
  })

  it('keeps opacity as #rrggbbaa only on a field that declares it, six digits when fully opaque', () => {
    expect(code('rgba(51, 102, 204, 0.5)', true)).toBe('#3366cc80')
    expect(code('#3366cc80', true)).toBe('#3366cc80')
    expect(code('rgba(51,102,204,0)', true)).toBe('#3366cc00')
    expect(code('rgba(51,102,204,1)', true)).toBe('#3366cc')
    expect(code('#3366CCFF', true)).toBe('#3366cc')
    expect(code('rgba(12, 200, 91, .3)', true)).toBe('#0cc85b4d')
  })

  it('takes the color and drops the opacity on a field without it, saying so', () => {
    expect(resolveColorText('#3366cc80', false)).toMatchObject({ kind: 'color', code: '#3366cc', droppedOpacity: true })
    expect(resolveColorText('rgba(51, 102, 204, 0.5)', false)).toMatchObject({ kind: 'color', code: '#3366cc', droppedOpacity: true })
    expect(resolveColorText('#3366ccff', false)).toMatchObject({ kind: 'color', code: '#3366cc', droppedOpacity: false })
    expect(resolveColorText('#3366cc', false)).toMatchObject({ kind: 'color', code: '#3366cc', droppedOpacity: false })
  })

  it('holds the last valid color while the text is not a color, and keeps the stored one for Enter', () => {
    expect(colorFieldDraft('cc6x', '#3366cc', '#cc6633', false)).toEqual({ invalid: true, enter: '#3366cc', droppedOpacity: false, live: '#cc6633' })
    expect(colorFieldDraft('teal', '#3366cc', '#cc6633', false)).toEqual({ invalid: false, enter: '#008080', droppedOpacity: false, live: '#008080' })
  })

  it('keeps a grey, white or black at the hue the edit was at, and the RGB of a fully clear color', () => {
    expect(pickedColor({ r: 128, g: 128, b: 128, a: 255 }, 220).h).toBe(220)
    expect(pickedColor({ r: 0, g: 0, b: 0, a: 255 }, 35).h).toBe(35)
    expect(pickedColor({ r: 51, g: 102, b: 204, a: 0 }, 35).h).toBeCloseTo(220, 5)
    for (const color of [{ r: 12, g: 200, b: 91, a: 77 }, { r: 51, g: 102, b: 204, a: 0 }, { r: 255, g: 254, b: 1, a: 255 }])
      expect(pickedRgba(pickedColor(color, 0))).toEqual(color)
  })
})

describe('workflow swatches', () => {
  it('puts the default first once, then used colors by count with ties in code order, eight in all', () => {
    const used = ['#cc6633', '#CC6633', 'c63', '#008080', 'teal', '#ffffff', '#000000', '#3366cc', '#3366CC', 'not a color', '#ff7468', '#32e6c5', '#141c1d', '#abcdef']
    expect(workflowSwatches('#3366cc', used, false)).toEqual([
      '#3366cc', '#cc6633', '#008080', '#000000', '#141c1d', '#32e6c5', '#abcdef', '#ff7468',
    ])
  })

  it('compares colors after normalizing for the field, and offers none for an unusable default', () => {
    expect(workflowSwatches('#3366cc', ['#3366cc80', '#3366cc40', '#112233'], false)).toEqual(['#3366cc', '#112233'])
    expect(workflowSwatches('#3366cc', ['#3366cc80', '#3366cc80', '#112233'], true)).toEqual(['#3366cc', '#3366cc80', '#112233'])
    expect(workflowSwatches(undefined, ['#112233'], false)).toEqual(['#112233'])
    expect(workflowSwatches('not a color', [], false)).toEqual([])
  })
})

describe('compact FLOAT precision', () => {
  it.each([
    [1, 0, '0.0'],
    [0.1, 0, '0.0'],
    [0.01, 0, '0.00'],
    [1e-5, -1.2, '-1.20000'],
    [0.1, 0.5019607843137255, '0.502'],
    [0.1, -0.0000102, '-0.0000102'],
    [0.1, 8, '8.0'],
    [0.01, 1, '1.00'],
    [0.1, 1.23456, '1.2346'],
    [1e-5, 1.2345678, '1.23457'],
    [1e-5, -0.0000102, '-0.00001'],
    [1e-5, -0.000000102, '-0.000000102'],
    [0.1, -0, '0.0'],
    [2.5e-3, 9007199254740991, '9007199254740991.0000'],
    [1e3, 1e21, '1000000000000000000000.0'],
  ])('formats step %s and value %s as %s without changing the value', (step, value, expected) => {
    const before = value
    expect(formatCompactFloat(value, spec('FLOAT', { step }))).toBe(expected)
    expect(value).toBe(before)
  })

  it('uses one descriptor formatter for editable and display-only numeric states', () => {
    expect(formatWidgetValue(1.3, spec('FLOAT', { step: 0.1 }))).toBe('1.3')
    expect(formatWidgetValue(1.3, spec('FLOAT', { step: 0.01 }))).toBe('1.30')
    expect(formatWidgetValue(8, spec('FLOAT', { step: 0.1 }))).toBe('8.0')
    expect(formatWidgetValue(8.7, spec('INT', { step: 1 }))).toBe('9')
  })

  it('formats COMBO labels without changing canonical stored values', () => {
    const combo = spec('COMBO', {
      options: [{ value: 'dinkster.euler', label: 'euler' }, { value: 'dinkster.karras', label: 'karras' }],
    })
    expect(formatWidgetValue('dinkster.euler', combo)).toBe('euler')
    expect(formatWidgetValue('dinkster.unknown', combo)).toBe('dinkster.unknown')
    expect(formatWidgetValue(['dinkster.euler', 'dinkster.karras'], { ...combo, widgetType: 'MULTI_COMBO' })).toBe('euler, karras')
  })
})

/**
 * Reusable compact-view invariant harness. Add a case to the matrix below
 * for each new compact kind so widths, text zones, and fixed shapes stay
 * covered without widget-specific geometry assertions.
 */
function expectCompactLayout(
  widgetType: string,
  value: Parameters<ReturnType<typeof registry>['viewsFor']>[0] | unknown,
  options: Record<string, unknown> = {},
): void {
  const view = registry().viewsFor(widgetType)[0]!
  for (const width of [80, 120, 240]) {
    const { ops, builder } = recordingBuilder()
    view.drawCompact(builder, value as never, spec(widgetType, { display_name: 'Long widget label', ...options }), {
      focused: false, connected: false, readonly: false,
    })
    const texts = ops.filter((op) => op.op === 'text')
    expect(texts.length, `${widgetType} at ${width}px emits text`).toBeGreaterThan(0)
    for (const text of texts) {
      const style = text.args[3] as { width?: number }
      expect(style.width, `${widgetType} text has an explicit clip zone`).toBeGreaterThan(0)
      expect(Number(style.width) * width, `${widgetType} text zone fits row`).toBeLessThanOrEqual(width)
    }
    for (const rect of ops.filter((op) => op.op === 'rect')) {
      const style = rect.args[4] as { fixedAspect?: string }
      if (style.fixedAspect !== undefined) expect(style.fixedAspect).toBe('square')
    }
  }
}

describe('open row side part facts', () => {
  const range = (widgetType: string, options: Record<string, unknown>) =>
    numberFieldFacts(spec(widgetType, options)).find((fact) => fact.key === 'range')?.text

  it('names one limit, both, or none', () => {
    expect(range('INT', { min: 0 })).toBe('0 or more')
    expect(range('INT', { max: 100 })).toBe('100 or less')
    expect(range('FLOAT', { min: -1.5, max: 2.5 })).toBe('-1.5 to 2.5')
    expect(range('INT', {})).toBeUndefined()
    expect(range('INT', { min: 10, max: 1 })).toBeUndefined()
  })

  it('treats the whole-number type limits as no limit, exact or rounded from JSON', () => {
    expect(range('INT', { min: 0, max: '18446744073709551615' })).toBe('0 or more')
    expect(range('INT', { min: 0, max: JSON.parse('18446744073709551615') })).toBe('0 or more')
    expect(range('INT', { min: '-9223372036854775808', max: '9223372036854775807' })).toBeUndefined()
    expect(range('INT', { min: 0, max: '18446744073709551614' })).toBe('0 to 18446744073709551614')
    expect(range('INT', { min: 0, max: 4294967295 })).toBe('0 to 4294967295')
  })
})

describe('registry', () => {
  it('CL10 validates numeric, combo, and asset defaults', () => {
    const r = registry()
    expect(r.kind('INT')!.defaultValue(spec('INT', {}, Number.NaN))).toBe(0)
    expect(r.kind('FLOAT')!.defaultValue(spec('FLOAT', {}, Number.POSITIVE_INFINITY))).toBe(0)
    expect(r.kind('COMBO')!.defaultValue(spec('COMBO', { options: [['value', 'Label']] }))).toBe('value')
    expect(r.kind('COMBO')!.defaultValue(spec('COMBO', {
      options: [{ value: 'dinkster.euler', label: 'euler', info: 'Euler sampler', folder: 'Basic' }],
    }))).toBe('dinkster.euler')
    expect(r.kind('COMBO')!.defaultValue(spec('COMBO', { options: [[{}, 'bad'], ['ok', 'Good']] }, {}))).toBe('ok')
    const asset = { digest: `blake3:${'a'.repeat(64)}`, name: 'x', size: -1, mediaType: 'image/png', virtualPath: 'x' }
    expect(r.kind('ASSET')!.valueSchema.validate(asset)).toBe(false)
  })

  it('COMBO preserves scalar identity for defaults, labels, and membership', () => {
    const combo = registry().kind('COMBO')!
    for (const value of ['auto', 8, 10, '8', true, 1, false, 1.25, '']) {
      const widget = spec('COMBO', { options: [{ value, label: 'Choice' }] }, value)
      expect(combo.valueSchema.validate(value)).toBe(true)
      expect(combo.defaultValue(widget)).toBe(value)
      expect(effectiveWidgetDefault(widget)).toBe(value)
      expect(formatWidgetValue(value, widget)).toBe('Choice')
      expect(combo.validate(value, widget)).toEqual([])
    }
    for (const [value, other] of [[8, '8'], [true, 1], [false, 0]] as const) {
      expect(combo.validate(other, spec('COMBO', { options: [value] }))).toHaveLength(1)
    }
    for (const value of [null, {}, [], Number.NaN, Infinity, -Infinity]) {
      expect(combo.valueSchema.validate(value)).toBe(false)
      const widget = spec('COMBO', { options: [false, 'fallback'] }, value)
      expect(combo.defaultValue(widget)).toBe(false)
      expect(effectiveWidgetDefault(widget)).toBe(false)
    }
    expect(registry().kind('MULTI_COMBO')!.valueSchema.validate([true])).toBe(false)
  })

  it('registers, resolves, and removes DOM editors by widget type', () => {
    const r = createWidgetRegistry()
    const editor = () => undefined
    const dispose = r.registerEditor('pack.TIMELINE', editor)
    expect(r.editorFor('pack.TIMELINE')).toBe(editor)
    expect(() => r.registerEditor('pack.TIMELINE', () => undefined)).toThrow(/already registered/)
    dispose()
    expect(r.editorFor('pack.TIMELINE')).toBeUndefined()
  })

  it('a stale kind disposer never removes a NEWER registration of the same type', () => {
    // Dispose-then-re-register is the pack reload story: the old pack's
    // disposer may fire late (async teardown), after the new pack already
    // registered. The identity guard makes that late call a no-op.
    const r = createWidgetRegistry()
    const original = registry().kind('INT')!
    const replacement = { ...original }
    const disposeOriginal = r.registerKind(original)
    disposeOriginal()
    r.registerKind(replacement)
    disposeOriginal() // stale: fires again after the replacement registered
    expect(r.kind('INT')).toBe(replacement)
  })

  it('view disposers remove by identity, leaving sibling views of the same kind intact', () => {
    const r = createWidgetRegistry()
    const base = registry().viewsFor('INT')[0]!
    const alt = { ...base, id: 'pack.alt-number' }
    const disposeBase = r.registerView(base)
    r.registerView(alt)
    disposeBase()
    expect(r.viewsFor('INT')).toEqual([alt])
    // The freed id is registrable again (reload story for views).
    expect(() => r.registerView(base)).not.toThrow()
    expect(r.viewsFor('INT')).toEqual([alt, base])
  })

  it('registers consumed core image, video, and model3d preview renderers by MIME channel', () => {
    const r = registry()
    expect(r.previewRendererFor('image/png')?.mediaKind).toBe('image')
    expect(r.previewRendererFor('video/webm')?.mediaKind).toBe('video')
    expect(r.previewRendererFor('model/gltf-binary')?.mediaKind).toBe('model3d')
    expect(r.previewRendererFor('audio/wav')).toBeUndefined()
    expect(r.previewRendererFor('application/json')).toBeUndefined()
  })

  it('prefers the first normal renderer over broad fallbacks and restores the fallback on disposal', () => {
    const r = registry()
    const exact: PreviewRenderer = {
      id: 'pack.exact-webm',
      mediaKind: 'video',
      canRender: (channel) => channel === 'video/webm',
      drawCompact: () => {},
    }
    const second: PreviewRenderer = {
      id: 'pack.second-webm',
      canRender: exact.canRender,
      drawCompact: () => {},
    }
    const disposeExact = r.registerPreviewRenderer(exact)
    const disposeSecond = r.registerPreviewRenderer(second)

    expect(r.previewRendererFor('video/mp4')?.id).toBe('core.video-preview')
    expect(r.previewRendererFor('video/webm')).toBe(exact)
    disposeExact()
    expect(r.previewRendererFor('video/webm')).toBe(second)
    disposeSecond()
    expect(r.previewRendererFor('video/webm')?.id).toBe('core.video-preview')
  })

})

describe('kind semantics', () => {

  it('INT validates range and integrality as warnings', () => {
    const kind = registry().kind('INT')!
    expect(kind.validate(3, spec('INT', { min: 0, max: 10 }))).toEqual([])
    expect(kind.validate(11, spec('INT', { min: 0, max: 10 }))).toHaveLength(1)
    expect(kind.validate(1.5, spec('INT', {}))).toHaveLength(1)
    expect(kind.valueSchema.validate(Number.MAX_SAFE_INTEGER + 1)).toBe(false)
    expect(kind.valueSchema.validate('9007199254740992')).toBe(true)
  })

  it('FLOAT validates finite numbers, defaults, and range diagnostics', () => {
    const kind = registry().kind('FLOAT')!
    expect(kind.valueSchema.validate(1.25)).toBe(true)
    expect(kind.valueSchema.validate('1.25')).toBe(false)
    expect(kind.valueSchema.validate(Number.POSITIVE_INFINITY)).toBe(false)
    expect(kind.defaultValue(spec('FLOAT', { min: 0.5 }))).toBe(0.5)
    expect(kind.defaultValue(spec('FLOAT', { min: 0.5 }, 2.25))).toBe(2.25)
    expect(kind.validate(-1, spec('FLOAT', { min: 0, max: 10 }))[0]?.code).toBe('widget.FLOAT.belowMin')
    expect(kind.validate(-1, spec('FLOAT', { min: 0, max: 10, special: [{ value: -1, label: 'auto' }] }))).toEqual([])
    expect(kind.validate(-1.5, spec('FLOAT', { min: 0, max: 10, special: [{ value: -1, label: 'auto' }] }))[0]?.code).toBe('widget.FLOAT.belowMin')
    expect(kind.validate(11, spec('FLOAT', { min: 0, max: 10 }))[0]?.code).toBe('widget.FLOAT.aboveMax')
  })

  it('COMBO validates against static options but not remote sources', () => {
    const kind = registry().kind('COMBO')!
    expect(kind.validate('euler', spec('COMBO', { options: ['euler'] }))).toEqual([])
    expect(kind.validate('nope', spec('COMBO', { options: ['euler'] }))).toHaveLength(1)
    expect(kind.validate('nope', { ...spec('COMBO', { options: ['euler'] }), editableOptions: true })).toEqual([])
    expect(kind.validate('nope', { ...spec('COMBO', { options: [] }), editableOptions: true })).toEqual([])
    const remote: WidgetSpec = { widgetType: 'COMBO', options: {}, remote: { route: '/models' } }
    expect(kind.validate('anything', remote)).toEqual([])
  })

  it('COMBO validates numeric and tuple-like options and reports unknown values', () => {
    const kind = registry().kind('COMBO')!
    const comboSpec = spec('COMBO', {
      options: [1, 2, ['stored', 'Display label'], { value: 'dinkster.euler', label: 'euler' }],
    })
    expect(kind.validate(2, comboSpec)).toEqual([])
    expect(kind.validate('stored', comboSpec)).toEqual([])
    expect(kind.validate('dinkster.euler', comboSpec)).toEqual([])
    expect(kind.validate('euler', comboSpec)[0]?.code).toBe('widget.COMBO.unknownOption')
    expect(kind.validate('Display label', comboSpec)[0]?.code).toBe('widget.COMBO.unknownOption')
    expect(kind.validate(3, comboSpec)[0]?.message).toContain('not in the option list')
  })

  it('ASSET selection validates source names without widening ordinary assets', () => {
    const kind = registry().kind('ASSET')!
    const asset = { digest: `blake3:${'a'.repeat(64)}`, name: 'model.vae', size: 42, mediaType: 'application/octet-stream', virtualPath: 'mounts/vae/model.vae' }
    for (const sourceKind of ['model/vae', 'model/diffusers', 'directory/input', 'directory/dataset']) {
      const selection: WidgetSpec = { widgetType: 'ASSET', options: {}, kind: sourceKind, selection: true, default: 'nested/source' }
      expect(kind.valueSchema.validate('nested/source', selection)).toBe(true)
      expect(kind.valueSchema.validate('pixel_space', selection)).toBe(true)
      expect(kind.valueSchema.validate(asset, selection)).toBe(sourceKind === 'model/vae')
      expect(kind.valueSchema.validate([asset], selection)).toBe(false)
      expect(kind.defaultValue(selection)).toBe('nested/source')
      expect(effectiveWidgetDefault(selection)).toBe('nested/source')
      expect(kind.valueSchema.validate('nested/source', { widgetType: 'ASSET', options: {}, kind: sourceKind })).toBe(false)
    }
    expect(kind.valueSchema.validate('pixel_space')).toBe(false)
    expect(kind.defaultValue(spec('ASSET', {}, 'pixel_space'))).toBeNull()
  })

  it('ASSET validates references and uses null for absent or invalid defaults', () => {
    const kind = registry().kind('ASSET')!
    const asset = {
      digest: `blake3:${'a'.repeat(64)}`,
      name: 'cat.png', size: 42, mediaType: 'image/png', virtualPath: 'input/cat.png',
    }
    expect(kind.valueSchema.validate(asset)).toBe(true)
    expect(kind.valueSchema.validate({ ...asset, digest: undefined })).toBe(false)
    expect(kind.valueSchema.validate({ ...asset, digest: 'sha256:bad' })).toBe(false)
    expect(kind.valueSchema.validate('cat.png')).toBe(false)
    expect(kind.valueSchema.validate(null)).toBe(true)
    expect(kind.defaultValue(spec('ASSET'))).toBeNull()
    expect(kind.defaultValue(spec('ASSET', {}, asset))).toEqual(asset)
    expect(kind.defaultValue(spec('ASSET', {}, { ...asset, size: Infinity }))).toBeNull()
    expect(kind.defaultView(spec('ASSET'))).toBe('core.asset')
  })

  it('preserves and displays source strings only for explicitly selection-marked ASSET widgets', () => {
    const r = registry()
    const kind = r.kind('ASSET')!
    const view = r.viewsFor('ASSET').find((entry) => entry.id === 'core.asset')!
    for (const name of ['pixel_space', 'taesd', 'vendor/model']) {
      const selection: WidgetSpec = { widgetType: 'ASSET', kind: 'model/vae', selection: true, options: {}, default: name }
      expect(kind.defaultValue(selection)).toBe(name)
      expect(effectiveWidgetDefault(selection)).toBe(name)
      const ordinary: WidgetSpec = { widgetType: 'ASSET', kind: 'model/vae', options: {}, default: name }
      expect(kind.defaultValue(ordinary)).toBeNull()
      expect(effectiveWidgetDefault(ordinary)).toBeUndefined()
      expect(kind.valueSchema.validate(name)).toBe(false)
      const { builder, ops } = recordingBuilder()
      view.drawCompact(builder, name, selection, { focused: false, connected: false, readonly: false })
      const text = ops.find((op) => op.op === 'text')?.args
      expect(text?.[2]).toBe(name)
      expect(text?.[3]).toMatchObject({ role: 'widgetValue' })
      expect(text?.[3]).not.toHaveProperty('placeholder', true)
    }
  })

  it('ASSET accepts AssetRef arrays (multi-select on list-of-asset declarations)', () => {
    const kind = registry().kind('ASSET')!
    const asset = {
      digest: `blake3:${'a'.repeat(64)}`,
      name: 'cat.png', size: 42, mediaType: 'image/png', virtualPath: 'input/cat.png',
    }
    // The value schema is SHAPE only, deliberately declaration-agnostic: an
    // array under a scalar declaration still LOADS - cardinality mismatch is
    // the backend's structural refusal at submit, never a vanishing value.
    expect(kind.valueSchema.validate([asset])).toBe(true)
    expect(kind.valueSchema.validate([asset, { ...asset, digest: `blake3:${'b'.repeat(64)}` }])).toBe(true)
    expect(kind.valueSchema.validate([])).toBe(true)
    expect(kind.valueSchema.validate([asset, 'cat.png'])).toBe(false)
    expect(kind.valueSchema.validate([asset, null])).toBe(false)
    expect(kind.valueSchema.validate([{ ...asset, digest: 'sha256:bad' }])).toBe(false)
    // An array default is as legal as a scalar one (same shape rule as the
    // value schema); a malformed member falls back to null like any other
    // unusable default.
    expect(kind.defaultValue(spec('ASSET', {}, [asset]))).toEqual([asset])
    expect(kind.defaultValue(spec('ASSET', {}, [asset, 'cat.png']))).toBeNull()
  })

})

describe('display/submission default agreement', () => {
  // Compile stages core's effectiveWidgetDefault when a widget input has no
  // stored value and no schema default: what the canvas SHOWS must be what
  // executes. This pins the agreement kind by kind so the two default
  // tables (display in kinds.ts, submission in core widget-defaults.ts)
  // cannot silently diverge.
  it('display defaults equal submission defaults for kinds with an intrinsic value', () => {
    const r = registry()
    for (const s of [
      spec('INT'),
      spec('INT', { min: 5 }),
      spec('FLOAT'),
      spec('FLOAT', { min: -1.5 }),
      spec('STRING'),
      spec('BOOLEAN'),
      spec('COLOR'),
      spec('CURVE'),
      spec('COMPOSITOR'),
      spec('COMBO', { options: ['a', 'b'] }),
      spec('COMBO', { options: [['v1', 'Label'], 'v2'] }),
      spec('INT', {}, 17),
      spec('STRING', {}, 'x'),
      spec('BOOLEAN', {}, true),
    ]) {
      expect(effectiveWidgetDefault(s), `${s.widgetType} ${JSON.stringify(s.options)}`)
        .toEqual(r.kind(s.widgetType)!.defaultValue(s))
    }
  })

  it('kinds whose display default is a placeholder have NO submission default', () => {
    // ASSET displays null ("explicitly unset") and an empty/remote
    // COMBO displays '' - placeholders a user can see through, not values a
    // prompt may execute with. Submission keeps the missing-input warning.
    expect(effectiveWidgetDefault(spec('ASSET'))).toBeUndefined()
    expect(effectiveWidgetDefault(spec('COMBO'))).toBeUndefined()
    expect(effectiveWidgetDefault(spec('COMBO', { options: [] }))).toBeUndefined()
  })
})

describe('VIDEO_EDIT', () => {
  it('accepts empty, partial, sentinel, and imported values without dropping unknown fields', () => {
    const kind = registry().kind('VIDEO_EDIT')!
    const widget = spec('VIDEO_EDIT', { features: ['trim', 'crop'] })
    for (const value of [
      {},
      { trim: {} },
      { trim: { start_time: 1.25, duration: 0 } },
      { crop: { x: 100, y: 40, width: 0, height: -1 } },
      { imported: { future: true }, trim: { vendor_field: 'keep' } },
    ]) {
      expect(kind.valueSchema.validate(value), JSON.stringify(value)).toBe(true)
      expect(kind.validate(value, widget), JSON.stringify(value)).toEqual([])
    }
    expect(kind.valueSchema.validate([])).toBe(false)
    expect(kind.validate({ trim: { duration: Number.NaN } }, widget)[0]!.code).toBe('widget.VIDEO_EDIT.invalidTrim')
    expect(kind.validate({ crop: { x: 1.5 } }, widget)[0]!.code).toBe('widget.VIDEO_EDIT.invalidCrop')
  })
})

describe('compact views', () => {
  it('COMPOSITOR displays stored recipe state without offering an editor', () => {
    const view = registry().viewsFor('COMPOSITOR').find((item) => item.id === 'core.compositor')!
    for (const [value, label] of [
      [{ version: 2, documentDigest: null, commands: [] }, 'Run to load layers'],
      [{ version: 2, documentDigest: `blake3:${'a'.repeat(64)}`, commands: [{ op: 'layer', id: 'layer-0', changes: { visible: false } }] }, '1 document edit'],
    ] as const) {
      const { builder, ops } = recordingBuilder()
      view.drawCompact(builder, value, spec('COMPOSITOR'), { focused: false, connected: false, readonly: false })
      expect(ops).toContainEqual(expect.objectContaining({ op: 'text', args: expect.arrayContaining([label]) }))
      expect(ops.filter((op) => op.op === 'hitRegion' || op.op === 'rect')).toEqual([])
    }
  })

  it('all representative compact views satisfy shared layout invariants across widths', () => {
    const long = 'a value long enough to require measured truncation'
    expectCompactLayout('INT', 123456789)
    expectCompactLayout('FLOAT', 12345.6789)
    expectCompactLayout('STRING', `${long}\nsecond line`, { multiline: true })
    expectCompactLayout('COMBO', long, { options: [long] })
    expectCompactLayout('COLOR', '#11223344')
    expectCompactLayout('COMPOSITOR', { version: 2, documentDigest: null, commands: [] })
  })

  it('STRING placeholders paint only empty values and preserve explicit empty versus absence', () => {
    const line = registry().viewsFor('STRING').find((v) => v.id === 'core.line')!
    const declared = recordingBuilder()
    line.drawCompact(declared.builder, '', spec('STRING', { placeholder: 'Describe a scene' }), {
      focused: false, connected: false, readonly: false,
    })
    expect(declared.ops).toContainEqual(expect.objectContaining({
      op: 'text', args: expect.arrayContaining(['Describe a scene', expect.objectContaining({ placeholder: true })]),
    }))
    const explicitEmpty = recordingBuilder()
    line.drawCompact(explicitEmpty.builder, '', spec('STRING', { placeholder: '' }), {
      focused: false, connected: false, readonly: false,
    })
    expect(explicitEmpty.ops.find((op) => op.op === 'text')?.args[3]).toMatchObject({ placeholder: true })
    const absent = recordingBuilder()
    line.drawCompact(absent.builder, '', spec('STRING'), {
      focused: false, connected: false, readonly: false,
    })
    expect(absent.ops.find((op) => op.op === 'text')?.args[3]).not.toHaveProperty('placeholder')
    const populated = recordingBuilder()
    line.drawCompact(populated.builder, 'literal', spec('STRING', { placeholder: 'ignored' }), {
      focused: false, connected: false, readonly: false,
    })
    expect(populated.ops.find((op) => op.op === 'text')?.args[2]).toBe('literal')
  })

  it.each([
    ['INT', 'core.number', {}],
    ['FLOAT', 'core.number', {}],
    ['FLOAT', 'core.slider', { display: 'slider', min: 0, max: 1 }],
  ])('an empty %s in %s shows its hint or nothing, never the word null', (type, viewId, options) => {
    const view = registry().viewsFor(type).find((v) => v.id === viewId)!
    const valueText = (extra: Record<string, unknown>, value: unknown) => {
      const { ops, builder } = recordingBuilder()
      view.drawCompact(builder, value as never, spec(type, { ...options, ...extra }), {
        focused: false, connected: false, readonly: false,
      })
      return ops.find((op) => op.op === 'text' && (op.args[3] as { role?: string }).role === 'widgetValue')!.args
    }
    expect(valueText({}, null)[2]).toBe('')
    expect(valueText({ placeholder: 'Any size' }, null)).toEqual([1, 0, 'Any size', expect.objectContaining({ placeholder: true })])
    expect(valueText({ placeholder: 'Any size' }, 0)[2]).toBe(type === 'INT' ? '0' : '0.0')
    // A declared special value shows its label; any other value its number.
    const special = { special: [{ value: 0, label: 'no limit' }] }
    expect(valueText(special, 0)[2]).toBe('no limit')
    expect(valueText(special, 1)[2]).toBe(type === 'INT' ? '1' : '1.0')
  })

  it('COLOR compact row asks for a square of the color directly before its exact stored text', () => {
    const view = registry().viewsFor('COLOR').find((candidate) => candidate.id === 'core.color')!
    const { ops, builder } = recordingBuilder()
    view.drawCompact(builder, '#00ff3380', spec('COLOR'), {
      focused: false, connected: false, readonly: false,
    })
    const value = ops.find((op) => op.op === 'text' && op.args[2] === '#00ff3380')
    expect(value?.args[3]).toMatchObject({ role: 'widgetValue', align: 'right', swatch: '#00ff3380' })
    const notAColor = recordingBuilder()
    view.drawCompact(notAColor.builder, 'teal', spec('COLOR'), { focused: false, connected: false, readonly: false })
    expect(notAColor.ops.find((op) => op.op === 'text')?.args[3]).not.toHaveProperty('swatch')
    expect(ops.some((op) => op.op === 'hitRegion')).toBe(true)
  })

  it.each([
    ['STRING', 'core.line'],
    ['STRING', 'core.text'],
    ['MARKDOWN', 'core.markdown'],
  ])('renders invalid imported %s values in %s without replacing them with a default', (type, viewId) => {
    const r = registry()
    const view = r.viewsFor(type).find((v) => v.id === viewId)!
    const widget = spec(type, { placeholder: 'Enter text' }, 'schema default')
    for (const [value, expected] of [[null, 'null'], [42, '42'], [{ bad: true }, '{"bad":true}']] as const) {
      const before = JSON.stringify(value)
      const { ops, builder } = recordingBuilder()
      view.drawCompact(builder, value, widget, { focused: false, connected: false, readonly: false })
      expect(ops.filter((op) => op.op === 'text').map((op) => op.args[2])).toEqual([expected])
      expect(ops.some((op) => op.op === 'text' && (op.args[3] as Record<string, unknown>)['placeholder'] === true)).toBe(false)
      expect(r.kind(type)!.valueSchema.validate(value)).toBe(false)
      expect(JSON.stringify(value)).toBe(before)
    }
  })

  it('multiline preview measures two rows and emits every canonical line', () => {
    const r = registry()
    const view = r.viewsFor('STRING').find((v) => v.id === 'core.text')!
    expect(view.measure(spec('STRING', { multiline: true }))).toEqual({ rows: 2 })
    const { ops, builder } = recordingBuilder()
    view.drawCompact(builder, 'a\nb\nc\nd', spec('STRING', { multiline: true }), {
      focused: false,
      connected: false,
      readonly: false,
    })
    const values = ops.filter((o) => o.op === 'text').map((o) => o.args[2])
    expect(values).toEqual(['a', 'b', 'c', 'd'])
    expect(ops.filter((o) => o.op === 'text').map((o) => o.args[1])).toEqual([0, 1, 2, 3])
  })

  it('BOOLEAN toggle renders labelOn/labelOff when present, true/false otherwise (wire v10)', () => {
    const view = registry().viewsFor('BOOLEAN').find((v) => v.id === 'core.toggle')!
    const draw = (value: boolean, options: Record<string, unknown>): unknown[] => {
      const { ops, builder } = recordingBuilder()
      view.drawCompact(builder, value, spec('BOOLEAN', options), { focused: false, connected: false, readonly: false })
      return ops.filter((o) => o.op === 'text').map((o) => o.args[2])
    }
    expect(draw(true, { labelOn: 'enable', labelOff: 'disable' })).toContain('enable')
    expect(draw(false, { labelOn: 'enable', labelOff: 'disable' })).toContain('disable')
    expect(draw(true, {})).toContain('true')
    expect(draw(false, { labelOn: 'enable' })).toContain('false') // one-sided label falls back per side
  })

  it.each([true, false])('BOOLEAN toggle emits its %s state as a compact affordance', (value) => {
    const view = registry().viewsFor('BOOLEAN').find((candidate) => candidate.id === 'core.toggle')!
    const { ops, builder } = recordingBuilder()
    view.drawCompact(builder, value, spec('BOOLEAN'), {
      focused: false, connected: false, readonly: false,
    })
    expect(ops).toContainEqual(expect.objectContaining({
      op: 'rect',
      args: expect.arrayContaining([expect.objectContaining({ role: 'toggleAffordance', checked: value })]),
    }))
  })

  it.each([
    [{ display: 'slider', min: 0, max: 10 }, 5, 0.5],
    [{ display: 'slider', min: 0, max: 10 }, -5, 0],
    [{ display: 'slider', min: 0, max: 10 }, 15, 1],
    [{ display: 'slider', max: 10 }, 5, undefined],
    [{ display: 'slider', min: 0 }, 5, undefined],
    [{ display: 'slider', min: 5, max: 5 }, 5, undefined],
    [{ display: 'slider', min: 10, max: 0 }, 5, undefined],
    [{ display: 'slider', min: 0, max: Number.POSITIVE_INFINITY }, 5, undefined],
    [{ display: 'slider', min: -Number.MAX_VALUE, max: Number.MAX_VALUE }, 0, 0.5],
    [{ min: 0, max: 10 }, 5, undefined],
    [{ display: 'number', min: 0, max: 10 }, 5, undefined],
    [{ display: 'knob', min: 0, max: 10 }, 5, undefined],
    [{ display: 'gradientslider', min: 0, max: 10 }, 5, undefined],
  ] as const)('numeric compact range affordance for options %j and value %s is %s', (options, value, fraction) => {
    const view = registry().viewsFor('INT').find((candidate) => candidate.id === 'core.number')!
    const { ops, builder } = recordingBuilder()
    view.drawCompact(builder, value, spec('INT', options), {
      focused: false, connected: false, readonly: false,
    })
    const fill = ops.find((op) => op.op === 'rect'
      && (op.args[4] as { role?: string }).role === 'numericRangeFill')
    if (fraction === undefined) expect(fill).toBeUndefined()
    else expect(fill?.args[4]).toMatchObject({ role: 'numericRangeFill', fraction })
  })

  it('selects a FLOAT slider only for bounded slider schemas and keeps number view selectable', () => {
    const r = registry()
    const slider = spec('FLOAT', { display: 'slider', min: -2, max: 3, precision: 3 })
    expect(r.kind('FLOAT')!.defaultView(slider)).toBe('core.slider')
    expect(r.viewsFor('FLOAT').filter((view) => view.isCompatible(slider)).map((view) => view.id)).toEqual(['core.number', 'core.slider'])
    for (const options of [{ display: 'slider' }, { display: 'slider', min: 2, max: 2 }, { display: 'slider', min: 3, max: 2 }, { min: -2, max: 3 }]) {
      expect(r.kind('FLOAT')!.defaultView(spec('FLOAT', options))).toBe('core.number')
    }
    expect(formatCompactFloat(1.2, slider)).toBe('1.200')
    expect(formatCompactFloat(1.8, spec('FLOAT', { precision: 0 }))).toBe('1.8')
  })

  it('retains a dynamic Slider choice and explains every incompatible range without offering unbounded sliders', () => {
    const r = registry()
    for (const [options, fallback] of [
      [{ min: -2, max: 3 }, false],
      [{ min: -2 }, true],
      [{ min: 3, max: 2 }, true],
      [{ min: -1e308, max: 1e308 }, true],
    ] as const) {
      const resolved = resolveWidgetRepresentation({ ...spec('FLOAT', options), looked: { max: { formula: 'limit' } } }, 'slider')
      expect(resolved.id).toBe('slider')
      expect(r.kind('FLOAT')!.defaultView(resolved.spec)).toBe(fallback ? 'core.number' : 'core.slider')
      expect(widgetRepresentationChoices(resolved.spec, resolved.id)?.note)
        .toBe(fallback ? 'Showing Number until the range is known.' : undefined)
    }
    for (const declaration of [spec('FLOAT'), { ...spec('FLOAT'), looked: { min: { formula: 'limit' } } }]) {
      expect(widgetRepresentationChoices(declaration, 'slider')).toBeUndefined()
    }
  })

  it.each([
    ['', ['']],
    ['a\n', ['a', '']],
    ['\na', ['', 'a']],
    ['a\n\nc', ['a', '', 'c']],
  ] as const)('multiline preview preserves empty and trailing lines %#', (value, expected) => {
    const view = registry().viewsFor('STRING').find((v) => v.id === 'core.text')!
    const { ops, builder } = recordingBuilder()
    view.drawCompact(builder, value, spec('STRING', { multiline: true }), {
      focused: false, connected: false, readonly: false,
    })
    const texts = ops.filter((o) => o.op === 'text')
    expect(texts.map((o) => o.args[2])).toEqual(expected)
  })
})
