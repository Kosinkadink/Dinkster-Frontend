/** Name/value fitting in the registry painter. */
import { registerCatalog, setLocale, type WidgetKind, type WidgetRegistry, type WidgetView } from '@dinkster/core'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createRegistryPainter, subgraphMarkRect } from '../src/registry-painter.js'
import { defaultWidgetPainter, fitItems, fitSummary } from '../src/renderer.js'
import type { WidgetPaintArgs } from '../src/renderer.js'
import { canvasPaintTokens, defaultTokens } from '../src/tokens.js'
import { widgetChromeRect, type LayoutRow } from '../src/layout.js'
import { numberRow } from './number-row.js'

beforeAll(() => {
  vi.stubGlobal('Path2D', class Path2D { constructor(readonly d: string) {} })
})
afterAll(() => vi.unstubAllGlobals())

function fakeCtx(charWidth = 6) {
  const texts: string[] = []
  const textCalls: Array<{ text: string; x: number; y: number; align: CanvasTextAlign; fill: string; font: string }> = []
  const clips: Array<{ x: number; y: number; width: number; height: number }> = []
  const fills: { x: number; y: number; width: number; height: number; fillStyle: string }[] = []
  const roundedFills: { x: number; y: number; width: number; height: number; radius: number; fillStyle: string }[] = []
  const strokes: Array<{ points: Array<{ x: number; y: number }>; strokeStyle: string }> = []
  const transforms: Array<{ method: 'translate' | 'scale'; x: number; y: number }> = []
  const images: Array<{ image: unknown; x: number; y: number; width: number; height: number }> = []
  let pendingRect: { x: number; y: number; width: number; height: number; radius: number } | undefined
  const arcs: Array<{ x: number; y: number; fillStyle: string }> = []
  let pendingArc: { x: number; y: number } | undefined
  let pendingPoints: Array<{ x: number; y: number }> = []
  const ctx = {
    fillStyle: '',
    strokeStyle: '',
    lineWidth: 1,
    font: '12px system-ui',
    globalAlpha: 1,
    textAlign: 'left',
    beginPath: () => { pendingPoints = []; pendingRect = undefined; pendingArc = undefined },
    save: () => {},
    restore: () => {},
    translate: (x: number, y: number) => { transforms.push({ method: 'translate', x, y }) },
    scale: (x: number, y: number) => { transforms.push({ method: 'scale', x, y }) },
    arc: (x: number, y: number) => { pendingArc = { x, y } },
    moveTo: (x: number, y: number) => { pendingPoints.push({ x, y }) },
    lineTo: (x: number, y: number) => { pendingPoints.push({ x, y }) },
    stroke() { strokes.push({ points: [...pendingPoints], strokeStyle: String(this.strokeStyle) }) },
    rect: (x: number, y: number, width: number, height: number) => { pendingRect = { x, y, width, height, radius: 0 } },
    clip: () => { if (pendingRect) clips.push(pendingRect) },
    roundRect: (x: number, y: number, width: number, height: number, radius: number) => { pendingRect = { x, y, width, height, radius } },
    fill() {
      if (pendingRect) roundedFills.push({ ...pendingRect, fillStyle: String(this.fillStyle) })
      if (pendingArc) arcs.push({ ...pendingArc, fillStyle: String(this.fillStyle) })
    },
    fillRect(x: number, y: number, width: number, height: number) {
      fills.push({ x, y, width, height, fillStyle: String(this.fillStyle) })
    },
    strokeRect: () => {},
    setLineDash: () => {},
    measureText: (t: string) => ({ width: t.length * charWidth }),
    drawImage: (image: unknown, x: number, y: number, width: number, height: number) => { images.push({ image, x, y, width, height }) },
    fillText(text: string, x: number, y: number) {
      texts.push(text)
      textCalls.push({ text, x, y, align: this.textAlign as CanvasTextAlign, fill: String(this.fillStyle), font: this.font })
    },
  }
  return { ctx: ctx as unknown as CanvasRenderingContext2D, texts, textCalls, clips, fills, roundedFills, strokes, arcs, transforms, images }
}

const LABEL = 'control_after_generate'

const rowWith = (value: unknown): Extract<LayoutRow, { kind: 'widget' }> => ({
  kind: 'widget',
  y: 0,
  height: 24,
  inset: 9.5,
  inputId: 'ctrl',
  valueKey: 'ctrl',
  address: { port: 'ctrl' },
  label: LABEL,
  type: { kind: 'concrete', name: 'INT' },
  viewId: 'core.number',
  rows: 1,
  spec: { widgetType: 'INT', options: {}, default: value as never },
})

/** `rowWith` measured as the app measures a number row. */
const numberRowWith = (value: unknown): Extract<LayoutRow, { kind: 'widget' }> => ({ ...rowWith(value), ...numberRow(rowWith(value).spec) })

const stubKind: WidgetKind = {
  type: 'INT',
  valueSchema: { version: 1, validate: (v): v is number => typeof v === 'number' },
  defaultValue: () => 0,
  validate: () => [],
  defaultView: () => 'core.number',
}
const stubView: WidgetView = {
  id: 'core.number',
  kind: 'INT',
  isCompatible: () => true,
  measure: () => ({ rows: 1 }),
  drawCompact: (scene, value) => { scene.text(1, 0, String(value), { align: 'right' }) },
}
const registry: WidgetRegistry = {
  registerKind: () => () => {},
  registerView: () => () => {},
  registerEditor: () => () => {},
  registerPreviewRenderer: () => () => {},
  kind: (type) => (type === stubKind.type ? stubKind : undefined),
  viewsFor: (kindType) => (kindType === stubKind.type ? [stubView] : []),
  editorFor: () => undefined,
  previewRendererFor: () => undefined,
}

const paint = (value: unknown, width: number): string[] => {
  const { ctx, texts } = fakeCtx()
  const args: WidgetPaintArgs = {
    ctx,
    row: numberRowWith(value),
    value: value as never,
    x: 0,
    y: 0,
    width,
    rowHeight: 24,
    connected: false,
    tokens: defaultTokens,
  }
  createRegistryPainter(registry)(args)
  return texts
}

it('keeps a folded Step line inside the plot for out-of-range points and values', () => {
  class RecordedPath {
    readonly points: number[][] = []
    moveTo(x: number, y: number) { this.points.push([x, y]) }
    lineTo(x: number, y: number) { this.points.push([x, y]) }
  }
  const original = globalThis.Path2D
  vi.stubGlobal('Path2D', RecordedPath)
  try {
    const recorded = fakeCtx()
    let line: RecordedPath | undefined
    Object.assign(recorded.ctx, {
      strokeRect: () => {}, setLineDash: () => {},
      stroke: (path?: RecordedPath) => { if (path?.points.length) line = path },
    })
    const view: WidgetView = {
      ...stubView, id: 'core.curve', kind: 'CURVE',
      drawCompact: (scene) => {
        scene.rect(0, 0, 1, 2, {
          role: 'curveSketch', interpolation: 'step', samples: [0.2, 1], held: [-1, 1.5],
          points: [[-1, 0.2], [0.25, 2], [0.75, -0.5], [1, 2], [1.5, 0.4]],
        })
        scene.text(1, 0, '5 points', { role: 'widgetValue', align: 'right', width: 1 })
      },
    }
    const curveRegistry = { ...registry, kind: () => stubKind, viewsFor: () => [view] }
    createRegistryPainter(curveRegistry)({
      ctx: recorded.ctx, row: { ...rowWith({}), viewId: 'core.curve', height: 52, spec: { widgetType: 'CURVE', options: {} } },
      value: {}, x: 0, y: 0, width: 300, rowHeight: 26, connected: false,
      tokens: { ...defaultTokens, widgetRowLook: 'raised-editors' },
    })
    const square = recorded.fills.find((fill) => fill.width === fill.height)!
    const inset = canvasPaintTokens.widget.curve.plotInset
    const span = square.width - 2 * inset
    const actual = line!.points.map(([x, y]) => [
      (x! - square.x - inset) / span, 1 - (y! - square.y - inset) / span,
    ])
    const expected = [[0, 0.2], [0.25, 0.2], [0.25, 1], [0.75, 1], [0.75, 0], [1, 0], [1, 1], [1, 1]]
    expect(actual).toHaveLength(expected.length)
    actual.forEach((point, index) => point.forEach((coordinate, axis) => expect(coordinate).toBeCloseTo(expected[index]![axis]!)))
    expect(recorded.arcs).toEqual([])
  } finally { vi.stubGlobal('Path2D', original) }
})

const paintString = (value: string, width: number): string[] => {
  return paintStringDetails(value, width).texts
}

const paintStringDetails = (value: string, width: number) => {
  const stringKind: WidgetKind = {
    ...stubKind,
    type: 'STRING',
    defaultValue: () => '',
    defaultView: () => 'core.line',
  }
  const lineView: WidgetView = {
    ...stubView,
    id: 'core.line',
    kind: 'STRING',
    drawCompact: (scene, resolved) => {
      scene.text(1, 0, String(resolved), { role: 'widgetValue', align: 'right', width: 1 })
    },
  }
  const stringRegistry: WidgetRegistry = {
    ...registry,
    kind: (type) => type === 'STRING' ? stringKind : undefined,
    viewsFor: (type) => type === 'STRING' ? [lineView] : [],
  }
  const painted = fakeCtx()
  createRegistryPainter(stringRegistry)({
    ctx: painted.ctx,
    row: {
      ...rowWith(value),
      inputId: 'text',
      valueKey: 'text',
      address: { port: 'text' },
      label: 'text',
      type: { kind: 'concrete', name: 'STRING' },
      viewId: 'core.line',
      spec: { widgetType: 'STRING', options: {}, default: '' },
    },
    value,
    x: 0,
    y: 0,
    width,
    rowHeight: 24,
    connected: false,
    tokens: defaultTokens,
  })
  return painted
}

const paintMultilineDetails = (
  height: number,
  width: number,
  value = 'one\ntwo\nthree\nfour\nfive',
  hovered = false,
  companion?: WidgetPaintArgs['companion'],
) => {
  const stringKind: WidgetKind = {
    ...stubKind,
    type: 'STRING',
    defaultValue: () => '',
    defaultView: () => 'core.text',
  }
  const textView: WidgetView = {
    ...stubView,
    id: 'core.text',
    kind: 'STRING',
    measure: () => ({ rows: 2 }),
    drawCompact: (scene, resolved) => {
      const empty = resolved === ''
      for (const [index, line] of (empty ? [''] : String(resolved).split('\n')).entries()) {
        scene.rect(0.9, index, 0.1, 1, { fill: `line-${index}` })
        scene.text(0, index, line, {
          role: 'widgetValue', width: 1, ...(empty ? { placeholder: true } : {}),
        })
      }
    },
  }
  const stringRegistry: WidgetRegistry = {
    ...registry,
    kind: (type) => type === 'STRING' ? stringKind : undefined,
    viewsFor: (type) => type === 'STRING' ? [textView] : [],
  }
  const painted = fakeCtx()
  createRegistryPainter(stringRegistry)({
    ctx: painted.ctx,
    row: {
      ...rowWith(value),
      height,
      inputId: 'text',
      valueKey: 'text',
      address: { port: 'text' },
      label: 'text',
      type: { kind: 'concrete', name: 'STRING' },
      viewId: 'core.text',
      rows: 2,
      spec: { widgetType: 'STRING', options: { multiline: true }, default: '' },
    },
    value,
    x: 0,
    y: 0,
    width,
    rowHeight: 24,
    connected: companion !== undefined,
    hovered,
    ...(companion === undefined ? {} : { companion }),
    tokens: defaultTokens,
  })
  return painted
}

describe('registry painter label/value split', () => {
  it.each([true, false])('paints the BOOLEAN toggle track and %s thumb position', (checked) => {
    const toggleView: WidgetView = {
      ...stubView, id: 'core.toggle', kind: 'BOOLEAN',
      drawCompact: (scene) => {
        scene.rect(1, 0, 0, 1, { role: 'toggleAffordance', checked })
        scene.text(1, 0, checked ? 'true' : 'false', {
          role: 'widgetValue', align: 'right', width: 1, reserveRight: 24,
        })
      },
    }
    const toggleKind: WidgetKind = {
      ...stubKind, type: 'BOOLEAN', defaultValue: () => false, defaultView: () => 'core.toggle',
    }
    const toggleRegistry: WidgetRegistry = {
      ...registry,
      kind: (type) => type === 'BOOLEAN' ? toggleKind : undefined,
      viewsFor: (type) => type === 'BOOLEAN' ? [toggleView] : [],
    }
    const painted = fakeCtx()
    createRegistryPainter(toggleRegistry)({
      ctx: painted.ctx,
      row: {
        ...rowWith(checked), label: 'enabled', viewId: 'core.toggle',
        spec: { widgetType: 'BOOLEAN', options: {}, default: false },
      },
      value: checked, x: 10, y: 20, width: 150, rowHeight: 24,
      connected: false, tokens: defaultTokens,
    })
    const track = painted.roundedFills.find((fill) => fill.fillStyle === (checked
      ? defaultTokens.colors.widgetAffordanceActive
      : defaultTokens.colors.widgetAffordance))
    const thumb = painted.roundedFills.find((fill) => fill.fillStyle === defaultTokens.colors.value)
    expect(track).toMatchObject({ width: 20, height: 10 })
    expect(thumb).toMatchObject({ width: 8, height: 8 })
    expect(thumb!.x).toBe(checked ? track!.x + 11 : track!.x + 1)
  })

  it('keeps the end of a pack view\'s row clear for its chevron once the view declares it', () => {
    const kind: WidgetKind = { ...stubKind, type: 'pack.choice', defaultView: () => 'pack.picker' }
    const picker: WidgetView = {
      id: 'pack.picker', kind: 'pack.choice', isCompatible: () => true, measure: () => ({ rows: 1 }),
      drawCompact: (scene, value) => {
        scene.rect(1, 0, 0, 1, { role: 'comboChevron' })
        scene.text(1, 0, String(value), { role: 'widgetValue', align: 'right', width: 1 })
      },
    }
    const valueRight = (view: WidgetView): number => {
      const painted = fakeCtx()
      createRegistryPainter({ ...registry, kind: () => kind, viewsFor: () => [view] })({
        ctx: painted.ctx, row: { ...rowWith('euler'), label: 'sampler', viewId: 'pack.picker', spec: { widgetType: 'pack.choice', options: {} } },
        value: 'euler', x: 10, y: 20, width: 200, rowHeight: 24, connected: false, tokens: defaultTokens,
      })
      return painted.textCalls.find((call) => call.text === 'euler')!.x
    }
    const geometry = defaultTokens.rowGeometry
    // The chevron's zone replaces the plain end inset; everything else stays put.
    expect(valueRight(picker) - valueRight({ ...picker, chevron: true })).toBe(geometry.stepperZone - geometry.textEndInset)
  })

  it('clips declared slider fill to the whole chrome independent of label width and paints text afterward', () => {
    const rangeView: WidgetView = {
      ...stubView,
      drawCompact: (scene) => {
        scene.rect(0, 0, 0.75, 1, { role: 'numericRangeFill', fraction: 0.75 })
        scene.text(1, 0, '75', { role: 'widgetValue', align: 'right', width: 1 })
      },
    }
    const painted = fakeCtx()
    createRegistryPainter({ ...registry, viewsFor: () => [rangeView] })({
      ctx: painted.ctx, row: {
        ...rowWith(75),
        label: 'gain',
        ...numberRow({ widgetType: 'INT', options: { display: 'slider', min: 0, max: 100 }, default: 75 }),
      }, value: 75, x: 10, y: 20,
      width: 150, rowHeight: 24, connected: false, tokens: defaultTokens,
    })
    const fill = painted.fills.find((candidate) => candidate.fillStyle === defaultTokens.colors.widgetRangeFillAccent)!
    const chrome = widgetChromeRect(10, 20, 150, 24, defaultTokens.rowGeometry.fieldInsetY)
    const clip = painted.clips.find((candidate) => candidate.y === chrome.y && candidate.height === chrome.height)!
    expect(clip).toMatchObject(chrome)
    expect(fill).toMatchObject({ x: chrome.x, y: chrome.y, height: chrome.height })
    expect(fill.width).toBeCloseTo(0.75 * chrome.width)
    expect(painted.textCalls.findIndex((call) => call.text === '75')).toBeGreaterThan(-1)
    expect(painted.textCalls.find((call) => call.text !== '75')?.fill)
      .toBe(defaultTokens.colors.label)
  })

  it('refuses a numeric range role when the widget does not declare slider display', () => {
    const rangeView: WidgetView = {
      ...stubView,
      drawCompact: (scene) => scene.rect(0, 0, 0.5, 1, { role: 'numericRangeFill', fraction: 0.5 }),
    }
    const painted = fakeCtx()
    createRegistryPainter({ ...registry, viewsFor: () => [rangeView] })({
      ctx: painted.ctx, row: {
        ...rowWith(50),
        ...numberRow({ widgetType: 'INT', options: { min: 0, max: 100 }, default: 50 }),
      }, value: 50, x: 10, y: 20,
      width: 150, rowHeight: 24, connected: false, tokens: defaultTokens,
    })
    expect(painted.fills.some((candidate) => candidate.fillStyle === defaultTokens.colors.widgetRangeFill)).toBe(false)
  })

  it('reserves a permanent multiline scrollbar gutter and paints the shared trackless thumb only for overflow', () => {
    const fits = paintMultilineDetails(74, 160, 'one\ntwo')
    const idle = paintMultilineDetails(74, 160)
    const thumbs = idle.roundedFills.filter((fill) => fill.fillStyle === defaultTokens.colors.scrollbarThumb)
    const scrollbar = thumbs[0]

    // The text starts at the x of the label over it.
    const label = idle.textCalls.find((call) => call.text === 'text' && call.y < 24)!
    expect(label.x).toBe(6)
    expect(idle.textCalls.find((call) => call.text === 'one')).toMatchObject({ x: label.x })
    expect(idle.clips.filter((clip) => clip.x === 0).map((clip) => clip.width)).toContain(152)
    expect(fits.roundedFills.some((fill) => fill.fillStyle === defaultTokens.colors.scrollbarThumb)).toBe(false)
    // One thumb and no track: 6 px wide, 1 px inside each side of the 8 px gutter.
    expect(thumbs).toHaveLength(1)
    expect(idle.roundedFills.some((fill) => fill.fillStyle === defaultTokens.colors.widgetAffordance)).toBe(false)
    expect(scrollbar).toMatchObject({ x: 153, y: 20, width: 6, radius: 3 })
    expect(scrollbar!.y + scrollbar!.height).toBeLessThanOrEqual(72)
  })

  it('draws the subgraph icon before a field\'s name across its whole 14 px box', () => {
    const painted = fakeCtx()
    const row = { ...numberRowWith(5), subgraphMark: { item: 'ctrl', label: LABEL } }
    createRegistryPainter(registry)({
      ctx: painted.ctx, row, value: 5, x: 10, y: 20, width: 200, rowHeight: 24, connected: false, tokens: defaultTokens,
    })
    const mark = subgraphMarkRect(row, 200, 24, defaultTokens, false, true)
    expect(mark.size).toBe(14)
    const at = painted.transforms.findIndex((call) =>
      call.method === 'translate' && call.x === 10 + mark.x && call.y === 20 + mark.y)
    // Lucide's 24-unit box drawn at 14 px, starting at the box's corner.
    expect(painted.transforms[at + 1]).toEqual({ method: 'scale', x: 14 / 24, y: 14 / 24 })
  })

  it('aligns read-only number locks at the left edge before the promoted mark and name', () => {
    for (const painter of [createRegistryPainter(registry), defaultWidgetPainter]) for (const wired of [false, true]) {
      const painted = fakeCtx()
      const row = { ...numberRowWith(5), label: 'Radius', readOnly: true as const, subgraphMark: { item: 'radius', label: 'Radius' } }
      painter({
        ctx: painted.ctx, row, value: 5, x: 10, y: 20, width: 200, rowHeight: 24, connected: false, tokens: defaultTokens,
        ...(wired ? { companion: { state: 'expected' as const, value: 5 } } : {}),
      })
      const icons = painted.transforms.filter((call) => call.method === 'translate')
      const name = painted.textCalls.find((call) => call.text === 'Radius')!
      expect(icons).toHaveLength(2)
      expect(icons[0]!.x).toBe(16)
      expect(icons[1]!.x - icons[0]!.x).toBe(18)
      expect(name.x - icons[1]!.x).toBe(18)
      expect(painted.texts).toContain('5')
    }
  })

  it('keeps a wired file icon, lock and promoted mark separate before its name', () => {
    const assetRegistry: WidgetRegistry = {
      ...registry,
      kind: () => ({ ...stubKind, type: 'ASSET' }),
      viewsFor: () => [{ ...stubView, id: 'core.asset', kind: 'ASSET',
        drawCompact: (scene) => scene.text(0, 0, 'frame.png', { role: 'widgetValue' }) }],
    }
    const painted = fakeCtx()
    const row = { ...rowWith(null), viewId: 'core.asset', label: 'Image', readOnly: true as const,
      subgraphMark: { item: 'image', label: 'Image' }, spec: { widgetType: 'ASSET', options: {} } }
    createRegistryPainter(assetRegistry)({ ctx: painted.ctx, row, value: null,
      companion: { value: { name: 'frame.png' }, state: 'expected' },
      x: 10, y: 20, width: 480, rowHeight: 24, connected: true,
      tokens: { ...defaultTokens, widgetRowLook: 'raised-editors' },
    })
    const icons = painted.transforms.filter((call) => call.method === 'translate')
    expect(icons[2]!.x).toBe(36)
    expect(icons[3]!.x - icons[2]!.x).toBe(18)
    expect(painted.textCalls.find((call) => call.text === 'Image')!.x - icons[3]!.x).toBe(18)
    expect(painted.texts).toContain('frame.png')
  })

  it.each([false, true])('keeps folded curve marks beside the name, clear of the sketch (promoted %s)', (promoted) => {
    const tokens = { ...defaultTokens, widgetRowLook: 'raised-editors' as const }
    const curveRegistry: WidgetRegistry = {
      ...registry,
      kind: () => ({ ...stubKind, type: 'CURVE', defaultValue: () => ({ points: [] }) }),
      viewsFor: () => [{ ...stubView, id: 'core.curve', kind: 'CURVE', drawCompact: () => {} }],
    }
    for (const value of [{ points: [] }, null]) {
      const painted = fakeCtx()
      const row = {
        ...rowWith(value), label: 'Curve', viewId: 'core.curve', height: 52, readOnly: true as const,
        spec: { widgetType: 'CURVE', options: {}, default: value },
        ...(promoted ? { subgraphMark: { item: 'curve', label: 'Curve' } } : {}),
      }
      createRegistryPainter(curveRegistry)({
        ctx: painted.ctx, row, value, x: 10, y: 20, width: 300, rowHeight: 24, connected: true, tokens,
      })
      const icons = painted.transforms.filter((call) => call.method === 'translate')
      const lock = icons[1]!
      const name = painted.textCalls.find((call) => call.text === 'Curve')!
      expect(lock.x).toBe(36)
      expect(lock.y + 7).toBe(20 + 24 / 2)
      expect(name.x - lock.x).toBe(promoted ? 36 : 18)
      if (promoted) {
        const mark = subgraphMarkRect(row, 300, 24, tokens, false, false)
        expect(icons[2]).toMatchObject({ x: 10 + mark.x, y: 20 + mark.y })
      }
    }
  })

  it('paints the COLOR compact view swatch as a filled square', () => {
    const color = '#3366cc80'
    const colorRow: Extract<LayoutRow, { kind: 'widget' }> = {
      ...rowWith(color),
      inputId: 'color', valueKey: 'color', label: 'color', viewId: 'core.color',
      spec: { widgetType: 'COLOR', options: {}, default: color },
    }
    const colorKind: WidgetKind = {
      ...stubKind, type: 'COLOR', defaultValue: () => color, defaultView: () => 'core.color',
    }
    const colorView: WidgetView = {
      ...stubView, id: 'core.color', kind: 'COLOR',
      drawCompact: (scene, value) => {
        scene.rect(0, 0, 1, 1, { role: 'widgetBackground' })
        scene.rect(0, 0.2, 0.12, 0.6, { fill: String(value), fixedAspect: 'square' })
        scene.text(1, 0, String(value).toUpperCase(), { align: 'right', width: 1, reserveLeft: 16 })
      },
    }
    const colorRegistry: WidgetRegistry = {
      ...registry,
      kind: (type) => type === 'COLOR' ? colorKind : undefined,
      viewsFor: (type) => type === 'COLOR' ? [colorView] : [],
    }
    const { ctx, fills } = fakeCtx()
    createRegistryPainter(colorRegistry)({
      ctx, row: colorRow, value: color, x: 0, y: 0, width: 160, rowHeight: 24,
      connected: false, tokens: defaultTokens,
    })
    expect(fills).toHaveLength(1)
    expect(fills[0]!.fillStyle).toBe(color)
    expect(fills[0]!.width).toBeCloseTo(12.4)
    expect(fills[0]!.height).toBeCloseTo(12.4)
    expect(fills[0]!.y).toBeCloseTo(5.8)
    expect(fills[0]!.x).toBeGreaterThanOrEqual(0)
    expect(fills[0]!.x + fills[0]!.width).toBeLessThanOrEqual(160)
  })

  it('aligns color squares beside different equal-length codes without changing label type', () => {
    const colorView: WidgetView = {
      ...stubView, id: 'core.color', kind: 'COLOR',
      drawCompact: (scene, value) => {
        scene.text(0, 0, 'Tint', { role: 'widgetLabel', width: 0.42 })
        scene.text(1, 0, String(value), {
          role: 'widgetValue', align: 'right', width: 0.58, swatch: value,
        })
      },
    }
    const colorRegistry: WidgetRegistry = {
      ...registry,
      kind: () => ({ ...stubKind, type: 'COLOR' }),
      viewsFor: () => [colorView],
    }
    const paintColor = (value: string) => {
      const painted = fakeCtx()
      painted.ctx.font = `13px ${defaultTokens.fontFamily}`
      painted.ctx.measureText = (text) => ({
        width: [...text].reduce((width, char) => width + (painted.ctx.font.includes('Mono') ? 7 : char === 'f' ? 4 : 7), 0),
      } as TextMetrics)
      createRegistryPainter(colorRegistry)({
        ctx: painted.ctx,
        row: { ...rowWith(value), label: 'color', viewId: 'core.color', spec: { widgetType: 'COLOR', options: {} } },
        value, x: 0, y: 0, width: 240, rowHeight: 24, connected: false, tokens: defaultTokens,
      })
      return painted
    }
    const white = paintColor('#ffffff')
    const black = paintColor('#000000')
    const whiteSquare = white.fills.find((fill) => fill.fillStyle === '#ffffff')!
    const blackSquare = black.fills.find((fill) => fill.fillStyle === '#000000')!
    expect(whiteSquare).toBeDefined()
    expect(blackSquare).toBeDefined()
    expect(whiteSquare.x).toBe(blackSquare.x)
    expect(white.textCalls.find((call) => call.text === 'color')?.font).toBe(`13px ${defaultTokens.fontFamily}`)
    expect(white.textCalls.find((call) => call.text === 'Tint')?.font).toBe(`13px ${defaultTokens.fontFamily}`)
    expect(white.textCalls.some((call) => call.text === '#ffffff')).toBe(true)
    expect(black.textCalls.some((call) => call.text === '#000000')).toBe(true)
  })

  it('a long label beside a short value renders in full at comfortable widths', () => {
    const texts = paint(20, 240)
    expect(texts).toContain(LABEL) // no '...' - the value did not need the space
    expect(texts).toContain('20')
  })

  // At 7 px a character, the 166 px row is the image row of the narrow node
  // that showed "Im..." beside the whole "Choose image".
  it.each([
    { label: 'Image', empty: 'Choose image' },
    { label: 'ckpt_name', empty: 'Choose model' },
  ])('keeps the $label label whole on an empty row and cuts "$empty" first', ({ label, empty }) => {
    const assetKind: WidgetKind = {
      ...stubKind, type: 'ASSET', defaultValue: () => null, defaultView: () => 'core.asset',
    }
    const assetView: WidgetView = {
      ...stubView, id: 'core.asset', kind: 'ASSET',
      drawCompact: (scene) => scene.text(1, 0, empty, {
        role: 'widgetValue', align: 'right', width: 1, placeholder: true,
      }),
    }
    const assetRegistry: WidgetRegistry = {
      ...registry,
      kind: (type) => type === 'ASSET' ? assetKind : undefined,
      viewsFor: (type) => type === 'ASSET' ? [assetView] : [],
    }
    const paintAt = (width: number) => {
      const painted = fakeCtx(7)
      createRegistryPainter(assetRegistry)({
        ctx: painted.ctx,
        row: { ...rowWith(null), label, viewId: 'core.asset', spec: { widgetType: 'ASSET', options: {}, default: null } },
        value: null, x: 0, y: 0, width, rowHeight: 24, connected: false, tokens: defaultTokens,
      })
      const italic = painted.textCalls.filter((call) => call.font.includes('italic'))
      const plain = painted.textCalls.filter((call) => !call.font.includes('italic'))
      return { label: plain[0]?.text ?? '', empty: italic[0]?.text ?? '' }
    }
    // Wide: both whole. The empty text keeps its muted italic look.
    expect(paintAt(260)).toEqual({ label, empty })
    // Narrower: the label stays whole and the empty text is cut, down to
    // nothing once the label's own width is all the field has.
    const whole = 44 + 7 * label.length + 12
    const cuts = [...[166, 150, 130, 115].filter((width) => width > whole), whole].map(paintAt)
    for (const cut of cuts) {
      expect(cut.label).toBe(label)
      expect(cut.empty === '' || cut.empty === empty || cut.empty.endsWith('...')).toBe(true)
      // A cut empty text keeps at least three letters before its ellipsis, or is not drawn.
      if (cut.empty.endsWith('...')) {
        expect(empty.startsWith(cut.empty.slice(0, -3))).toBe(true)
        expect(cut.empty.slice(0, -3).replace(/\s/g, '').length).toBeGreaterThanOrEqual(3)
      }
    }
    expect(cuts.some((cut) => cut.empty.endsWith('...'))).toBe(true)
    expect(cuts[0]!.empty).not.toBe(empty)
    expect(cuts.at(-1)!.empty).toBe('')
    // Only a row too narrow for the label alone cuts the label.
    const tight = paintAt(44 + 7 * label.length)
    expect(tight.label).not.toBe(label)
    expect(tight.label.endsWith('...')).toBe(true)
    expect(tight.empty).toBe('')
  })

  it.each([
    ['cat.png', 230],
    ['design-test-tone-2s.wav', 304],
    ['design-test-tone-2s.wav', 230],
    ['clip_00001.mp4', 230],
    ['clip_00002.mp4', 230],
    ['to\u{1f600}-with-a-long-name.wav', 244],
  ] as const)('keeps both ends and the extension of stored file %s readable at width %s', (name, width) => {
    const assetKind: WidgetKind = {
      ...stubKind, type: 'ASSET', defaultValue: () => null, defaultView: () => 'core.asset',
    }
    const assetView: WidgetView = {
      ...stubView, id: 'core.asset', kind: 'ASSET',
      drawCompact: (scene) => scene.text(1, 0, name, { role: 'widgetValue', align: 'right', width: 1 }),
    }
    const painted = fakeCtx(7)
    createRegistryPainter({
      ...registry,
      kind: (type) => type === 'ASSET' ? assetKind : undefined,
      viewsFor: (type) => type === 'ASSET' ? [assetView] : [],
    })({
      ctx: painted.ctx,
      row: { ...rowWith(null), label: 'reference image', viewId: 'core.asset', spec: { widgetType: 'ASSET', options: {}, default: null } },
      value: { name }, x: 0, y: 0, width, rowHeight: 24, connected: false, tokens: defaultTokens,
    })
    const call = painted.textCalls.find((call) => call.align === 'right')!
    const drawn = call.text
    expect(painted.textCalls.find((call) => call.align === 'left')!.text).toBe('reference image')
    if (name === 'cat.png') {
      expect(drawn).toBe(name)
    } else {
      expect(drawn).not.toBe(name)
      expect(drawn).toContain('...')
      expect(drawn.endsWith(name.slice(-5))).toBe(true)
      const [beginning, ending] = drawn.split('...')
      expect(beginning!.length).toBeGreaterThan(0)
      expect(name.startsWith(beginning!)).toBe(true)
      expect(name.endsWith(ending!)).toBe(true)
      expect(Math.abs(beginning!.length - (ending!.length - 4))).toBeLessThanOrEqual(1)
      expect(drawn).not.toMatch(/[\uD800-\uDFFF]/u)
      const clip = painted.clips.at(-1)!
      expect(call.x - drawn.length * 7).toBeGreaterThanOrEqual(clip.x)
    }
  })

  it('shows one chosen file\'s picture in place of its type icon, and its name while any of it fits', () => {
    const name = 'ComfyUI_00042_.png'
    const assetKind: WidgetKind = { ...stubKind, type: 'ASSET', defaultValue: () => null, defaultView: () => 'core.asset' }
    const assetView: WidgetView = {
      ...stubView, id: 'core.asset', kind: 'ASSET',
      drawCompact: (scene) => scene.text(1, 0, name, { role: 'widgetValue', align: 'right', width: 1 }),
    }
    const paintWith = (picture: CanvasImageSource | null, width: number) => {
      const painted = fakeCtx(7)
      createRegistryPainter({
        ...registry,
        kind: (type) => type === 'ASSET' ? assetKind : undefined,
        viewsFor: (type) => type === 'ASSET' ? [assetView] : [],
      })({
        ctx: painted.ctx,
        row: { ...rowWith(null), label: 'image', viewId: 'core.asset', spec: { widgetType: 'ASSET', options: { accept: ['image/*'] }, default: null } },
        value: { name }, x: 0, y: 0, width, rowHeight: 24, connected: false, tokens: defaultTokens,
        editorSummary: { thumbnails: [picture] },
      })
      return { images: painted.images, value: painted.textCalls.find((call) => call.align === 'right')?.text ?? '' }
    }
    const picture = { naturalWidth: 320, naturalHeight: 80, width: 32, height: 32 } as HTMLImageElement
    const { iconInset, iconSize } = canvasPaintTokens.widget.opener
    expect(paintWith(picture, 400)).toEqual({ images: [{ image: picture, x: iconInset, y: (24 - iconSize) / 2 + iconSize * 3 / 8, width: iconSize, height: iconSize / 4 }], value: name })
    // A picture still loading keeps the type icon and reserves nothing beside the name.
    expect(paintWith(null, 400)).toEqual({ images: [], value: name })
    // Too narrow for both ends of the name, its beginning stays.
    const narrow = paintWith(picture, 130).value
    expect(narrow).toMatch(/^C.*\.\.\.$/)
  })

  it('paints the host summary of a folded editor row in place of the view text, an empty one whole', () => {
    const editorKind: WidgetKind = {
      ...stubKind, type: 'LOAD_3D', defaultValue: () => null, defaultView: () => 'core.load3d',
    }
    const editorView: WidgetView = {
      ...stubView, id: 'core.load3d', kind: 'LOAD_3D',
      drawCompact: (scene) => scene.text(1, 0, '3D viewport', {
        role: 'widgetValue', align: 'right', width: 1,
        parts: [{ text: '3D viewport' }], shorter: ['3D'],
      }),
    }
    const editorRegistry: WidgetRegistry = {
      ...registry,
      kind: (type) => type === 'LOAD_3D' ? editorKind : undefined,
      viewsFor: (type) => type === 'LOAD_3D' ? [editorView] : [],
    }
    const paintSummary = (editorSummary: WidgetPaintArgs['editorSummary']) => {
      const painted = fakeCtx()
      createRegistryPainter(editorRegistry)({
        ctx: painted.ctx,
        row: {
          ...rowWith(null), label: 'camera', viewId: 'core.load3d',
          spec: { widgetType: 'LOAD_3D', options: {}, default: null },
        },
        value: { camera: 'state' }, x: 0, y: 0, width: 160, rowHeight: 24, connected: false,
        tokens: { ...defaultTokens, widgetRowLook: 'raised-editors' },
        ...(editorSummary === undefined ? {} : { editorSummary }),
      })
      return painted
    }
    const empty = paintSummary({ text: 'No model', placeholder: true })
    expect(empty.texts).not.toContain('3D viewport')
    const placeholder = empty.textCalls.find((call) => call.text === 'No model')!
    expect(placeholder.fill).toBe(defaultTokens.colors.label)
    expect(placeholder.font).toContain('italic')
    // A named value shares the row with its label like any value.
    const named = paintSummary({ text: 'chair.glb' }).textCalls.find((call) => call.text.startsWith('cha'))!
    expect(named.fill).toBe(defaultTokens.colors.value)
    expect(named.font).not.toContain('italic')
    expect(paintSummary(undefined).texts.some((text) => text.startsWith('3D'))).toBe(true)
    // A tall thumbnail keeps its aspect ratio inside the square beside the text.
    const thumbnail = { width: 80, height: 320 } as ImageBitmap
    const withPicture = paintSummary({ text: 'No model', thumbnail })
    const call = withPicture.textCalls.find((text) => text.text.startsWith('No'))!
    const { size, gap } = canvasPaintTokens.widget.valueThumbnail
    expect(withPicture.images).toEqual([{ image: thumbnail, x: Math.round(call.x - call.text.length * 6 - gap - size) + size * 3 / 8, y: (24 - size) / 2, width: size / 4, height: size }])
    expect(paintSummary({ text: 'No model', placeholder: true }).images).toEqual([])
  })

  it('drops a save row\'s name before cutting its place, and cuts the place only when it alone does not fit', () => {
    const saveKind: WidgetKind = { ...stubKind, type: 'SAVE_TARGET', defaultValue: () => null, defaultView: () => 'core.saveTarget' }
    const saveView = (valueFirst: boolean): WidgetView => ({
      ...stubView, id: 'core.saveTarget', kind: 'SAVE_TARGET',
      drawCompact: (scene) => scene.text(1, 0, 'Outputs/ComfyUI', {
        role: 'widgetValue', align: 'right', width: 1, ...(valueFirst ? { valueFirst: true } : {}),
        parts: [{ text: 'Outputs', look: 'resolved' }, { text: '/ComfyUI' }],
      }),
    })
    const paintAt = (width: number, valueFirst = true) => {
      const painted = fakeCtx()
      createRegistryPainter({
        ...registry,
        kind: (type) => type === 'SAVE_TARGET' ? saveKind : undefined,
        viewsFor: (type) => type === 'SAVE_TARGET' ? [saveView(valueFirst)] : [],
      })({
        ctx: painted.ctx,
        row: { ...rowWith(null), label: 'save to', viewId: 'core.saveTarget', spec: { widgetType: 'SAVE_TARGET', options: {}, default: null } },
        value: { prefix: 'ComfyUI' }, x: 0, y: 0, width, rowHeight: 24, connected: false,
        tokens: { ...defaultTokens, widgetRowLook: 'raised-editors' },
      })
      return [...painted.texts].reverse().join('|')
    }
    expect(paintAt(300)).toBe('save to|Outputs|/ComfyUI')
    // Too narrow for both: the name goes and the place reads in full.
    expect(paintAt(170)).toBe('Outputs|/ComfyUI')
    // A row whose name matters keeps it and cuts both, as before.
    expect(paintAt(170, false)).toMatch(/^sa.*\.\.\.\|/)
    // Too narrow for the place alone: its end is cut.
    expect(paintAt(135)).toMatch(/^Outputs\|\/\w+\.\.\.$/)
  })

  it.each([200, 360])('keeps a Curve header fixed when folded and puts its picture before the count at width %s', (width) => {
    const curveKind: WidgetKind = { ...stubKind, type: 'CURVE', defaultValue: () => ({ points: [] }), defaultView: () => 'core.curve' }
    const curveView: WidgetView = {
      ...stubView, id: 'core.curve', kind: 'CURVE',
      drawCompact: (scene) => {
        scene.rect(0, 0, 1, 2, { role: 'curveSketch', samples: [], points: [], held: [] })
        scene.text(1, 0, '3 points', { role: 'widgetValue', align: 'right', width: 1 })
        scene.text(0, 1, 'Monotone cubic', { role: 'curveJoin' })
      },
    }
    const painter = createRegistryPainter({ ...registry,
      kind: (type) => type === 'CURVE' ? curveKind : undefined,
      viewsFor: (type) => type === 'CURVE' ? [curveView] : [],
    })
    const draw = (unfolded: boolean, labelHidden = false) => {
      const painted = fakeCtx()
      painter({ ctx: painted.ctx, row: { ...rowWith(null), label: 'Curve', viewId: 'core.curve',
        height: unfolded ? 24 : 48, rows: unfolded ? 1 : 2, ...(unfolded ? { unfolded: true as const } : {}),
        spec: { widgetType: 'CURVE', options: {} } },
      value: { points: [] }, x: 37, y: 61, width, rowHeight: 24, connected: false,
      tokens: { ...defaultTokens, widgetRowLook: 'raised-editors' }, labelHidden })
      return painted
    }
    const folded = draw(false)
    const open = draw(true)
    const name = folded.textCalls.find((call) => call.text === 'Curve')!
    const header = open.textCalls.find((call) => call.text === 'Curve')!
    expect([name.x, name.y]).toEqual([header.x, header.y])
    expect(folded.transforms[0]).toEqual(open.transforms[0])
    const picture = folded.fills.find((fill) => fill.width === fill.height && fill.width > 16)!
    const count = folded.textCalls.find((call) => call.text === '3 points')!
    expect(picture.x).toBeGreaterThan(name.x + name.text.length * 6)
    expect(picture.x + picture.width).toBeLessThan(count.x - count.text.length * 6)
    const interpolation = folded.textCalls.find((call) => call.align === 'left' && call.y > name.y)!
    expect(interpolation.x).toBe(name.x)
    expect(interpolation.y).toBeGreaterThan(name.y)
    expect(interpolation.x + interpolation.text.length * 6).toBeLessThan(picture.x)
    const headed = draw(false, true)
    expect(headed.texts).not.toContain('Curve')
    const join = headed.textCalls.find((call) => call.align === 'left' && call.fill === defaultTokens.colors.valueMark)!
    expect(join.text).not.toBe('')
    expect('Monotone cubic'.startsWith(join.text.replace(/\.\.\.$/, ''))).toBe(true)
    expect([join.x, join.y]).toEqual([name.x, name.y])
    expect(headed.textCalls.find((call) => call.text === '3 points')!.x).toBe(count.x)
    expect(headed.fills.find((fill) => fill.width === fill.height && fill.width > 16)).toEqual(picture)
  })

  it('measures a custom BOOLEAN label from the text the view paints', () => {
    const booleanKind: WidgetKind = {
      ...stubKind, type: 'BOOLEAN', defaultValue: () => false, defaultView: () => 'core.toggle',
    }
    const booleanView: WidgetView = {
      ...stubView, id: 'core.toggle', kind: 'BOOLEAN',
      drawCompact: (scene) => {
        scene.rect(1, 0, 0, 1, { role: 'toggleAffordance', checked: true })
        scene.text(1, 0, 'On', {
          role: 'widgetValue', align: 'right', width: 1, reserveRight: 24,
        })
      },
    }
    const booleanRegistry: WidgetRegistry = {
      ...registry,
      kind: (type) => type === 'BOOLEAN' ? booleanKind : undefined,
      viewsFor: (type) => type === 'BOOLEAN' ? [booleanView] : [],
    }
    const painted = fakeCtx()
    createRegistryPainter(booleanRegistry)({
      ctx: painted.ctx,
      row: {
        ...rowWith(true), label: 'enable model optimization', viewId: 'core.toggle',
        spec: { widgetType: 'BOOLEAN', options: { labelOn: 'On' }, default: false },
      },
      value: true, x: 0, y: 0, width: 112, rowHeight: 24, connected: false, tokens: defaultTokens,
    })
    expect(painted.texts).toContain('On')
  })

  it('keeps the number name whole before shortening a long value', () => {
    const texts = paint(1.2345678901234568e+23, 220)
    const label = texts.find((t) => t.startsWith(LABEL.slice(0, 3)))
    expect(label).toBe(LABEL)
    const value = texts.find((t) => t !== LABEL)
    expect(value).toBe('')
  })

  it('keeps the text label beside a long single-line STRING value', () => {
    const long = 'beautiful scenery nature glass bottle landscape, '.repeat(20)
    // 121px is the painter width at the production 140px node minimum after
    // the standard 9.5px row inset on both sides.
    for (const width of [121, 160, 428, 720]) {
      const texts = paintString(long, width)
      expect(texts, `width ${width}`).toContain('text')
      const value = texts.find((text) => text.startsWith('beautiful'))
      expect(value, `width ${width}`).toBeDefined()
      expect(value!.endsWith('...'), `width ${width}`).toBe(true)
    }
  })

  it('clips the long STRING value after the complete label at every row width', () => {
    const long = 'beautiful scenery nature glass bottle landscape, '.repeat(20)
    for (const width of [121, 160, 428, 720]) {
      const painted = paintStringDetails(long, width)
      const label = painted.textCalls.find((call) => call.text === 'text')!
      const value = painted.textCalls.find((call) => call.text.startsWith('beautiful'))!
      const clip = painted.clips.at(-1)!
      expect(label.align).toBe('left')
      expect(value.align).toBe('right')
      expect(label.x + 4 * 6).toBeLessThanOrEqual(clip.x)
      expect(clip.x).toBeGreaterThanOrEqual(0)
      expect(clip.x + clip.width).toBeLessThanOrEqual(width)
      expect(value.x).toBeLessThanOrEqual(width)
    }
  })

  it.each([
    [76, 3, 3],
    [88, 3, 3],
    [100, 4, 4],
    [120, 5, 5],
  ] as const)('clips multiline text and rect operations to a %ipx allocation', (height, textRows, rectRows) => {
    for (const width of [121, 320]) {
      const painted = paintMultilineDetails(height, width)
      expect(painted.texts).toEqual(['text', ...['one', 'two', 'three', 'four', 'five'].slice(0, textRows)])
      expect(painted.fills).toHaveLength(rectRows)
      expect(painted.textCalls[0]).toMatchObject({ text: 'text', align: 'left' })
      expect(painted.textCalls.slice(1).every((call) => call.x >= 0 && call.x <= width)).toBe(true)
      expect(painted.clips.every((clip) => clip.y >= 0 && clip.y + clip.height <= height)).toBe(true)
      if (height === 88) {
        expect(painted.clips.some((clip) => clip.y === 65 && clip.height === 16)).toBe(true)
      }
    }
  })

  it('wraps a long canonical line into measured visual rows without ellipsizing', () => {
    const painted = paintMultilineDetails(100, 160, 'alpha beta gamma delta epsilon\nsecond canonical')
    expect(painted.texts.some((text) => text.endsWith('...'))).toBe(false)
    expect(painted.texts).toContain('text')
    expect(painted.texts).toContain('alpha beta gamma delta')
    expect(painted.texts).toContain('epsilon')
    expect(painted.texts).toContain('second canonical')
    const values = painted.textCalls.filter((call) => call.text.includes('alpha') || call.text.includes('epsilon') || call.text === 'second canonical')
    expect(values.map((call) => call.y)).toEqual([35, 55, 75])
    const label = painted.textCalls.find((call) => call.text === 'text')!
    const valueClip = painted.clips.find((clip) => clip.y === 25 && clip.x === 0)!
    expect(valueClip).toMatchObject({ x: 0, width: 152 })
    expect(valueClip.x).toBeLessThan(label.x)
  })

  it('draws a wired value inside the box where typed text sits, in the wired-value style', () => {
    const arriving = 'hello there\nsecond line'
    const typed = paintMultilineDetails(100, 160, arriving)
    const wired = paintMultilineDetails(100, 160, 'stored words', false, { value: arriving, state: 'expected' })
    const lines = (painted: ReturnType<typeof paintMultilineDetails>) =>
      painted.textCalls.filter((call) => call.text !== 'text').map(({ text, x, y }) => ({ text, x, y }))
    expect(lines(wired)).toEqual(lines(typed))
    expect(wired.textCalls.find((call) => call.text === 'text')).toMatchObject(typed.textCalls.find((call) => call.text === 'text')!)
    const value = wired.textCalls.find((call) => call.text === 'hello there')!
    expect(value.font).toContain('italic')
    expect(value.fill).toBe(defaultTokens.colors.companionValue)
    // An arriving value is what the box holds, so it is not struck through.
    expect(wired.strokes).toEqual([])
  })

  it('keeps the following canonical line at row one after consuming trailing wrap whitespace', () => {
    const painted = paintMultilineDetails(76, 160, `alpha${' '.repeat(30)}\nsecond canonical`)
    const values = painted.textCalls.filter((call) => call.text.trimEnd() === 'alpha' || call.text === 'second canonical')
    expect(values.map((call) => ({ text: call.text.trimEnd(), y: call.y }))).toEqual([
      { text: 'alpha', y: 35 },
      { text: 'second canonical', y: 55 },
    ])
  })
})

describe('an automatic value', () => {
  beforeAll(() => {
    registerCatalog('en', { 'automaticField.auto': 'auto' })
    registerCatalog('zh', { 'automaticField.auto': 'zidong' })
  })
  const paintAutomatic = (value: number | undefined, automatic: NonNullable<Extract<LayoutRow, { kind: 'widget' }>['automatic']>, kept?: string) => {
    const { ctx, textCalls, arcs } = fakeCtx()
    createRegistryPainter(registry)({
      ctx,
      row: { ...numberRowWith(24), label: 'frame_rate', automatic, ...(kept === undefined ? {} : { kept }) },
      value,
      x: 0,
      y: 0,
      width: 280,
      rowHeight: 24,
      connected: false,
      tokens: defaultTokens,
    })
    const shown = String(value ?? automatic.value)
    const word = textCalls.find((call) => call.text !== 'frame_rate' && call.text !== shown)
    return { value: textCalls.find((call) => call.text === shown)!, word, arcs }
  }
  const gap = canvasPaintTokens.widget.valueWordGap

  it('shows the word auto, a gap, then the worked-out value, dimmed, with no dot', () => {
    const { value, word, arcs } = paintAutomatic(undefined, { value: 30, state: 'worked-out' })
    expect(value.text).toBe('30')
    expect(value.fill).toBe(defaultTokens.colors.label)
    expect(word).toMatchObject({ align: 'right', fill: defaultTokens.colors.label })
    // Right-aligned at 6 px a character: the word ends one gap before the value starts.
    expect(gap).toBeGreaterThanOrEqual(8)
    expect(value.x - 2 * 6 - word!.x).toBe(gap)
    expect(arcs).toEqual([])
  })

  it('puts a warning dot before auto when the default is used', () => {
    const { value, word, arcs } = paintAutomatic(undefined, { value: 24, state: 'default', reason: 'failed' })
    expect([word?.text, value.text]).toEqual(['auto', '24'])
    expect(arcs).toHaveLength(1)
    expect(arcs[0]!.fillStyle).toBe(defaultTokens.colors.warningMark)
    // Right-aligned value: the dot sits left of the word.
    expect(arcs[0]!.x).toBeLessThan(word!.x - 4 * 6)
  })

  it('draws the word in the current language, as the open field does', () => {
    setLocale('zh')
    try {
      expect(paintAutomatic(undefined, { value: 30, state: 'worked-out' }).word?.text).toBe('zidong')
    } finally {
      setLocale('en')
    }
  })

  it('reads the kept word only, with no auto and no dot, on a row kept for its wire', () => {
    const { value, word, arcs } = paintAutomatic(undefined, { value: 24, state: 'default', reason: 'failed' }, 'Kept for the wire on its output.')
    expect(word?.text).not.toBe('auto')
    expect(value.text).toBe('24')
    expect(value.x - 2 * 6 - word!.x).toBe(gap)
    expect(arcs).toEqual([])
  })

  it('shows a stored value as any value', () => {
    const { value, arcs } = paintAutomatic(25, { value: 24, state: 'worked-out' })
    expect(value.text).toBe('25')
    expect(value.fill).toBe(defaultTokens.colors.value)
    expect(arcs).toEqual([])
  })

  it('keeps the name and auto marking while showing the number whole or not at all', () => {
    for (const state of ['default', 'worked-out'] as const) {
      for (const width of [140, 280]) {
        const { ctx, texts, arcs } = fakeCtx()
        createRegistryPainter(registry)({
          ctx, row: { ...numberRowWith(24), label: 'fps', automatic: { value: 1234567890123, state } },
          value: undefined, x: 0, y: 0, width, rowHeight: 24, connected: false, tokens: defaultTokens,
        })
        expect(new Set(texts.filter(Boolean))).toEqual(new Set(width === 140 ? ['auto', 'fps'] : ['1234567890123', 'auto', 'fps']))
        expect(arcs).toHaveLength(state === 'default' ? 1 : 0)
      }
    }
  })
})

describe('a row of items shows as many as fit and counts the rest', () => {
  it('lists every item when all fit, else the ones that fit and +N, cutting the first only when it alone is too wide', () => {
    const { ctx } = fakeCtx()
    expect(fitItems(ctx, ['1', '0.5', '0.25', '12'], 200)).toBe('1, 0.5, 0.25, 12')
    // '1, 0.5 +2' is 54 px and '1, 0.5, 0.25 +1' is 90 px.
    expect(fitItems(ctx, ['1', '0.5', '0.25', '12'], 60)).toBe('1, 0.5 +2')
    const cut = fitItems(ctx, ['checkpoint-name', 'x'], 60)
    expect(cut.endsWith('... +1')).toBe(true)
    expect(cut.length * 6).toBeLessThanOrEqual(60)
  })

  it('keeps whole items, then cuts the first, and shows the count only when the cut name would say less', () => {
    const { ctx } = fakeCtx()
    const items = ['dpmpp_2m_sde', 'euler', 'dpmpp_2m']
    // 'dpmpp_2m_sde, euler +1' is 132 px; 'dpmpp_2m_sde +2' is 90 px.
    expect(fitItems(ctx, items, 132, '3 selected')).toBe('dpmpp_2m_sde, euler +1')
    expect(fitItems(ctx, items, 100, '3 selected')).toBe('dpmpp_2m_sde +2')
    // At 84 px the cut 'dpmpp_2m... +2' keeps 8 characters (48 px), less
    // than the 60 px count, so the count stands alone.
    expect(fitItems(ctx, items, 84, '3 selected')).toBe('3 selected')
    // A long first name keeps enough of itself to beat the count.
    expect(fitItems(ctx, ['a-very-long-checkpoint-name', 'x', 'y'], 120, '3 assets')).toBe('a-very-long-ch... +2')
    // Below the count's own width, the count is cut like any text.
    expect(fitItems(ctx, items, 42, '3 selected')).toBe('3 se...')
    // Without a count the first item is always cut as before.
    expect(fitItems(ctx, items, 84)).toBe('dpmpp_2m... +2')
  })

  it('tries shorter forms, keeps a suffix while cutting, and falls to the count last', () => {
    const { ctx } = fakeCtx()
    const box = { text: 'x 8, y 12; 512 x 768', shorter: ['8, 12 / 512 x 768'] }
    expect(fitSummary(ctx, box, 120)).toBe('x 8, y 12; 512 x 768')
    expect(fitSummary(ctx, box, 110)).toBe('8, 12 / 512 x 768')
    expect(fitSummary(ctx, box, 60)).toBe('8, 12 /...')
    const markdown = { text: '# A long heading line (4 lines)', suffix: ' (4 lines)', count: '4 lines' }
    expect(fitSummary(ctx, markdown, 186)).toBe('# A long heading line (4 lines)')
    expect(fitSummary(ctx, markdown, 120)).toBe('# A lon... (4 lines)')
    // The cut '# ...' would keep 2 characters, less than '4 lines'.
    expect(fitSummary(ctx, markdown, 90)).toBe('4 lines')
  })
})
