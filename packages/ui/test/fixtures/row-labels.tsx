import {
  CanvasRenderer,
  InteractionController,
  canvasColorsForTheme,
  canvasTypePaintForTheme,
  createRegistryPainter,
  defaultTokens,
  type LayoutRow,
  type WidgetMeasure,
} from '@dinkster/canvas'
import { registerCatalog, type Json, type WidgetSpec } from '@dinkster/core'
import english from '../../../app/src/locales/en.json' with { type: 'json' }
import {
  createWidgetRegistry,
  registerCoreWidgets,
  widgetRegistrationDoors,
} from '@dinkster/widgets'
import { rowStateExamples } from '../../../canvas/gallery/row-states.js'
import { createSignal } from 'solid-js'
import { render } from 'solid-js/web'
import { CanvasRowField } from '../../src/canvas-field.js'

export function mountTyping(kind: 'number' | 'text' | 'multiline' | 'asset' = 'number') {
  const container = document.createElement('div')
  document.body.replaceChildren(container)
  const [value, setValue] = createSignal('1')
  const label = { number: 'Width', text: 'Caption', multiline: 'Notes', asset: 'Image' }[kind]
  const dispose = render(() => <CanvasRowField look="flat-title" rowWidth={260}
    label={label} value={value()}
    onInput={setValue} inputLabel={label} place="right" sideTop={0}
    {...(kind === 'number' ? { onStep: () => undefined, unit: 'px', mark: <span>Auto</span> } : {})}
    {...(kind === 'multiline' ? { textareaRef: () => undefined } : {})} />, container)
  return { dispose }
}

export function mount(pointer = false) {
  registerCatalog('en', english)
  const registry = createWidgetRegistry()
  registerCoreWidgets(widgetRegistrationDoors(registry))
  const tokens = {
    ...defaultTokens,
    widgetEditing: 'in-row' as const,
    ...canvasTypePaintForTheme('dark'),
    colors: canvasColorsForTheme('dark'),
  }
  const canvas = document.createElement('canvas')
  canvas.width = 1080
  canvas.height = 900
  const ctx = canvas.getContext('2d')!
  ctx.font = `${tokens.fontSize}px ${tokens.fontFamily}`
  const measure = (text: string) => ctx.measureText(text).width
  const widgetMeasure: WidgetMeasure = (spec) => {
    const kind = registry.kind(spec.widgetType)
    const view = registry
      .viewsFor(spec.widgetType)
      .find((candidate) => candidate.id === kind?.defaultView(spec))
    return view === undefined
      ? undefined
      : { viewId: view.id, rows: view.measure(spec).rows }
  }
  const scene = rowStateExamples(tokens, measure, widgetMeasure).promoted[0]!
    .scene
  const node = scene.nodes.find((node) => node.id === 'inner')!
  const original = node.layout.rows.find(
    (row): row is Extract<LayoutRow, { kind: 'widget' }> =>
      row.kind === 'widget' && row.label === 'strength',
  )!
  const { readOnly: _readOnly, disabled: _disabled, inert: _inert, boundaryOwned: _boundaryOwned, ...editable } = original
  const painter = createRegistryPainter(registry)
  const fill = ctx.fillText.bind(ctx)
  type Draw = {
    text: string
    left: number
    right: number
    align: CanvasTextAlign
  }
  let draws: Draw[] = []
  ctx.fillText = (text, x, y) => {
    const width = ctx.measureText(text).width
    draws.push({
      text,
      left: ctx.textAlign === 'right' ? x - width : x,
      right: ctx.textAlign === 'right' ? x : x + width,
      align: ctx.textAlign,
    })
    fill(text, x, y)
  }
  const kinds: readonly {
    title: string
    view: string
    spec: WidgetSpec
    values: readonly Json[]
    seed?: boolean
  }[] = [
    {
      title: 'Number',
      view: 'core.number',
      spec: { widgetType: 'FLOAT', options: {} },
      values: [0.75, 123456789.125],
    },
    {
      title: 'Choice',
      view: 'core.select',
      spec: {
        widgetType: 'COMBO',
        options: { choices: ['euler', 'A very long selected option'] },
      },
      values: ['euler', 'A very long selected option'],
    },
    {
      title: 'Text',
      view: 'core.line',
      spec: { widgetType: 'STRING', options: {} },
      values: ['fox', 'A red fox in deep winter snow'],
    },
    {
      title: 'Seed',
      view: 'core.number',
      spec: { widgetType: 'INT', options: { control_after_generate: true } },
      values: [1, '18446744073709551615'],
      seed: true,
    },
  ]
  const samples: {
    width: number
    kind: string
    label: string
    value: Json
    draws: Draw[]
  }[] = []
  ctx.fillStyle = tokens.colors.canvasBackground
  ctx.fillRect(0, 0, canvas.width, canvas.height)
  for (const [column, width] of [153, 220, 320].entries()) {
    const x = 20 + column * 350
    ctx.fillStyle = tokens.colors.value
    fill(`Width ${width}`, x, 25)
    let y = 45
    for (const kind of kinds) {
      ctx.fillStyle = tokens.colors.label
      fill(kind.title, x, y)
      y += 15
      for (const label of ['strength', 'A considerably longer field name']) {
        for (const value of kind.values) {
          const row = {
            ...editable,
            label,
            viewId: kind.view,
            spec: kind.spec,
            ...(kind.seed ? { controllerMode: 'fixed' as const } : {}),
          }
          draws = []
          painter({
            ctx,
            row,
            value,
            x,
            y,
            width,
            rowHeight: row.height,
            tokens,
            connected: false,
          })
          samples.push({ width, kind: kind.title, label, value, draws })
          y += 40
        }
      }
      y += 25
    }
  }
  const policies: { label: string; width: number; value: Json; draws: Draw[] }[] = []
  ctx.save()
  ctx.beginPath()
  ctx.rect(0, 0, 0, 0)
  ctx.clip()
  for (const label of ['choice', 'text 1', 'text 12']) {
    for (const [width, value] of [[220, 'A deliberately long value that cannot fit'], [130, 'abcdefghijk'], [95, 'A deliberately long value that cannot fit']] as const) {
      draws = []
      painter({ ctx, row: { ...editable, label, viewId: 'core.line', spec: { widgetType: 'STRING', options: {} } },
        value, x: 0, y: 0, width, rowHeight: original.height, tokens, connected: false })
      policies.push({ label, width, value, draws })
    }
  }
  for (const [viewId, spec, value] of [
    ['core.markdown', { widgetType: 'MARKDOWN', options: {} }, '# Heading\nline two\nline three'],
    ['core.multiSelect', { widgetType: 'MULTI_COMBO', options: {} }, ['DPM++ 2M SDE', 'Euler', 'DPM++ 2M']],
  ] as const) {
    for (const width of [168, 320]) {
      draws = []
      painter({ ctx, row: { ...editable, label: 'populated', viewId, spec },
        value: value as Json, x: 0, y: 0, width, rowHeight: original.height, tokens, connected: false })
      policies.push({ label: 'populated', width, value: value as Json, draws })
    }
  }
  for (const width of [150, 300, 600]) {
    const value = ['a.png', 'clip.webm', 'c.png', 'd.png', 'e.png'].map((name) => ({
      name, digest: `blake3:${'a'.repeat(64)}`, mediaType: 'image/png', size: 100, virtualPath: `input/${name}`,
    }))
    draws = []
    painter({ ctx, row: { ...editable, label: 'files', viewId: 'core.asset', spec: { widgetType: 'ASSET', options: { accept: ['image/*', 'video/*'] } } },
      value, x: 0, y: 0, width, rowHeight: original.height, tokens, connected: false,
      editorSummary: { thumbnails: value.map(() => canvas) } })
    policies.push({ label: 'files', width, value, draws })
  }
  const places: { width: number; draws: Draw[] }[] = []
  for (const width of [124, 154, 168, 180, 264]) {
    for (const prefix of ['3d/ComfyUI', 'video/Dinkster', 'a/considerably/longer/saved/name']) {
      draws = []
      painter({
        ctx, row: { ...editable, label: '', viewId: 'core.saveTarget', spec: { widgetType: 'SAVE_TARGET', options: {} } },
        value: { prefix }, x: 0, y: 0, width, rowHeight: original.height,
        tokens: { ...tokens, widgetRowLook: 'raised-editors' }, connected: false,
      })
      places.push({ width, draws: draws.filter((draw) => draw.text !== '') })
    }
  }
  ctx.restore()
  document.body.replaceChildren(canvas)
  const dragCanvas = document.createElement('canvas')
  dragCanvas.width = dragCanvas.height = 1000
  dragCanvas.style.width = '1000px'
  dragCanvas.style.height = '400px'
  document.body.append(dragCanvas)
  let name = ''
  const renderer = new CanvasRenderer(dragCanvas, tokens, (args) => {
    const draw = args.ctx.fillText.bind(args.ctx)
    args.ctx.fillText = (text, x, y) => {
      if (
        args.row.label === 'A considerably longer field name' &&
        args.ctx.textAlign === 'left'
      )
        name = text
      draw(text, x, y)
    }
    painter(args)
    args.ctx.fillText = draw
    if (args.row.label === 'A considerably longer field name') {
      dragCanvas.dataset.name = name
      dragCanvas.dataset.value = String(args.value)
    }
  })
  renderer.setReducedMotion(true)
  renderer.setScene({
    ...scene,
    boundaryNodes: [],
    links: [],
    netStubs: [],
    nodes: scene.nodes.map((candidate) =>
      candidate.id !== node.id
        ? candidate
        : {
            ...candidate,
            layout: {
              ...candidate.layout,
              width: 220 + original.inset * 2,
              rows: [
                { ...editable, spec: { widgetType: 'INT', options: {} }, label: 'A considerably longer field name' },
              ],
            },
            node: {
              ...candidate.node,
              values: { ...candidate.node.values, [original.valueKey]: 1 },
            },
          },
    ),
  })
  const scale = pointer ? 2 : 1
  renderer.setViewport({ x: -node.x * scale + 20, y: -node.y * scale + 20, scale })
  renderer.renderNow()
  const idle = name
  if (pointer) {
    canvas.remove()
    dragCanvas.style.width = '1000px'
    new InteractionController(dragCanvas, renderer, {
      dispatch: () => ({ ok: true }),
    })
    return { samples, policies, places, idle, edits: [], point: { x: 20 + (original.inset + 150) * scale, y: 20 + (original.y + original.height / 2) * scale } }
  }
  const edits = [1, 10, 100, 1000, 999, 1000, 1, 1].map((value, index) => {
    renderer.setRowDrag(
      index < 7
        ? { nodeId: node.id, valueKey: original.valueKey, value }
        : undefined,
    )
    renderer.renderNow()
    return name
  })
  renderer.dispose()
  return { samples, policies, places, idle, edits }
}
