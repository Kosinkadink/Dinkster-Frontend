import { For, createEffect, createSignal, onCleanup } from 'solid-js'
import type { InputSpec, NodeSchema, WidgetRegistry } from '@dinkster/core'
import {
  CanvasRenderer,
  canvasColorsForTheme,
  canvasGridLayer,
  canvasPaintTokens,
  canvasTypePaintForTheme,
  createRegistryPainter,
  defaultTokens,
  pinPosition,
  subgraphBadge,
  type DesignTokens,
  type TextMeasurer,
  type WidgetMeasure,
} from '@dinkster/canvas'
import { sceneOf, type Graph } from '../../canvas/gallery/switch-primitive.js'
import { ProductButton, ProductScrollbar } from '../src/index.js'

const image = { kind: 'concrete' as const, name: 'IMAGE' }
const input: InputSpec = { kind: 'input', id: 'image', displayName: 'image', type: image, optional: false }
const scale: InputSpec = {
  kind: 'input', id: 'scale', displayName: 'Scale', type: { kind: 'concrete', name: 'FLOAT' }, optional: false,
  widget: { widgetType: 'FLOAT', default: 2, options: { min: 1, max: 4, step: 0.5 } },
}
const schema = (type: string, body: NodeSchema['body']): NodeSchema => ({
  type, displayName: type, category: 'gallery', source: 'v3', isOutputNode: false, body,
})
const output = { kind: 'output' as const, id: 'image', displayName: 'image', type: image }
const load = schema('Load image', [output])
const upscale = schema('Upscale', [input, scale, output])
const sharpen = schema('Sharpen', [input, output])
const save = schema('Save image', [input])

type Example = 'view' | 'wires' | 'nested' | 'selection' | 'field'
const examples: readonly { id: Example; title: string; caption: string }[] = [
  { id: 'view', title: 'A node and its open frame', caption: 'Open in place keeps the parent canvas visible. Close returns to the same subgraph node; entering the subgraph stays available.' },
  { id: 'wires', title: 'Wires cross at boundary pins', caption: 'The image enters and leaves through a pin on each edge. The wire inside continues from that same pin to the inner node.' },
  { id: 'nested', title: 'A frame inside a frame', caption: 'Sharpen is a second subgraph opened inside Upscale pass. Each frame keeps its own name, mark, Close control and boundary pins.' },
  { id: 'selection', title: 'Select, move and resize', caption: 'Selection outlines the frame. Moving carries the contents; resizing changes the room around them, not the node sizes.' },
  { id: 'field', title: 'A field shown without a wire', caption: 'The inner Scale row is the only field. It shows this use\'s value and the same subgraph mark as the entered subgraph; there is no second row under the frame title.' },
]

/** Gallery-only frame drawing with interactive presentation controls. */
function FrameExample(props: { id: Example; registry: WidgetRegistry; theme: 'dark' | 'light'; open?: boolean }) {
  let canvas!: HTMLCanvasElement
  const [opened, setOpened] = createSignal(props.open ?? props.id !== 'view')
  const [selected, setSelected] = createSignal(props.id === 'selection')
  const [moved, setMoved] = createSignal(false)
  const [resized, setResized] = createSignal(false)

  createEffect(() => {
    const open = opened()
    const picked = selected()
    const dx = moved() ? 20 : 0
    const dy = moved() ? 35 : 0
    const nested = props.id === 'nested'
    const field = props.id === 'field'
    const frame = { x: 225 + dx, y: 25 + dy, width: (nested ? 600 : 540) + (resized() ? 70 : 0), height: (nested ? 290 : 220) + (resized() ? 45 : 0) }
    const tokens: DesignTokens = {
      ...defaultTokens,
      ...canvasTypePaintForTheme(props.theme),
      colors: canvasColorsForTheme(props.theme),
    }
    const context = document.createElement('canvas').getContext('2d')!
    const measure: TextMeasurer = (text, role) => {
      const title = role === 'title' || role === 'renamedTitle'
      context.font = `${title ? `${canvasPaintTokens.type.semiboldWeight} ` : ''}${title ? tokens.titleFontSize : tokens.fontSize}px ${tokens.fontFamily}`
      return context.measureText(text).width
    }
    const widgetMeasure: WidgetMeasure = (spec) => {
      const kind = props.registry.kind(spec.widgetType)
      const view = props.registry.viewsFor(spec.widgetType).find((view) => view.id === kind?.defaultView(spec))
      return view ? { viewId: view.id, rows: view.measure(spec).rows } : undefined
    }
    const body: Graph = {
      name: 'Upscale pass',
      nodes: { up: { type: upscale, x: 0, y: 0 } },
      boundary: { body: [
        { kind: 'input', id: 'image', displayName: 'image', binds: { kind: 'port', node: 'up', port: 'image' } },
        ...(field ? [{ kind: 'input', id: 'scale', displayName: 'Scale', binds: { kind: 'port', node: 'up', port: 'scale' }, promoted: true, wireHidden: true }] : []),
        { kind: 'output', id: 'image-out', displayName: 'image', binds: { kind: 'port', node: 'up', port: 'image' } },
      ] },
    }
    const graph: Graph = open ? {
      nodes: {
        load: { type: load, x: 15, y: 120, width: 165 },
        up: { type: upscale, x: frame.x + 60, y: frame.y + 65, width: 180 },
        sharp: { type: sharpen, x: frame.x + (nested ? 336 : 295), y: frame.y + (nested ? 120 : 65), width: nested ? 148 : 180 },
        save: { type: save, x: 870, y: 120, width: 165 },
      },
      links: [['load', 'image', 'up', 'image'], ['up', 'image', 'sharp', 'image'], ['sharp', 'image', 'save', 'image']],
    } : {
      nodes: {
        load: { type: load, x: 15, y: 120, width: 165 },
        pass: { type: upscale, instanceOf: 'body', x: 330, y: 100, width: 230, values: { scale: 2 } },
        save: { type: save, x: 870, y: 120, width: 165 },
      },
      links: [['load', 'image', 'pass', 'image'], ['pass', 'image-out', 'save', 'image']],
    }
    let scene = sceneOf(tokens, measure, widgetMeasure, { root: graph, body }, { graph: 'root' })
    if (open) scene = {
      ...scene,
      links: scene.links.flatMap((link) => {
        const crossings = link.from.kind === 'port' && link.from.node === 'load'
          ? [{ x: frame.x, y: link.y2 }]
          : link.to.kind === 'port' && link.to.node === 'save'
            ? [...(nested ? [{ x: frame.x + 544, y: link.y1 }] : []), { x: frame.x + frame.width, y: link.y1 }]
            : nested ? [{ x: frame.x + 276, y: link.y2 }] : []
        const points = [{ x: link.x1, y: link.y1 }, ...crossings, { x: link.x2, y: link.y2 }]
        return points.slice(1).map((point, index) => ({
          ...link, id: `${link.id}:${index}`,
          x1: points[index]!.x, y1: points[index]!.y, x2: point.x, y2: point.y,
        }))
      }),
    }
    if (field && open) scene = {
      ...scene,
      nodes: scene.nodes.map((node) => node.id !== 'up' ? node : {
        ...node,
        layout: { ...node.layout, rows: node.layout.rows.map((row) => row.kind === 'widget' && row.inputId === 'scale'
          ? { ...row, subgraphMark: { item: 'scale', label: 'Scale' } } : row) },
      }),
    }
    const headerScene = sceneOf(tokens, measure, widgetMeasure, { root: {
      nodes: { pass: { type: upscale, instanceOf: 'body', x: frame.x, y: frame.y } },
    }, body }, { graph: 'root' })
    const header = headerScene.nodes[0]!
    const inner = { x: frame.x + 276, y: frame.y + 65, width: 268, height: 190 }
    const frameHeader = (id: string, bounds: typeof frame, title: string) => ({
      ...header, id, x: bounds.x, y: bounds.y,
      layout: { ...header.layout, title, width: bounds.width, height: header.layout.headerHeight,
        minHeight: header.layout.headerHeight, rows: [], pins: [] },
    })
    if (open) scene = { ...scene, nodes: [
      frameHeader('frame', frame, 'Upscale pass'),
      ...(nested ? [frameHeader('nested-frame', inner, 'Sharpen')] : []),
      ...(props.id === 'view' ? [{ ...header, id: 'closed-comparison', x: 15, y: frame.y,
        layout: { ...header.layout, width: 165 } }] : []),
      ...scene.nodes,
    ] }
    canvas.style.width = '940px'
    canvas.style.height = `${nested ? 350 : 315}px`
    const renderer = new CanvasRenderer(canvas, tokens, createRegistryPainter(props.registry))
    renderer.setReducedMotion(true)
    renderer.setViewport({ x: 0, y: 0, scale: 0.9 })
    renderer.setScene(scene)
    const marks = [subgraphBadge(1), { id: 'gallery.close', glyph: 'Close', icon: 'panel-top-close' as const,
      placement: 'title' as const, color: tokens.colors.label }]
    renderer.setBadges(open ? { frame: marks, 'closed-comparison': [subgraphBadge(1)],
      ...(nested ? { 'nested-frame': marks } : {}) } : { pass: [subgraphBadge(1)] })
    const frameGrid = canvasGridLayer(tokens, canvasPaintTokens.frameGrid)
    if (open) renderer.setCanvasLayers([canvasGridLayer(tokens), {
      id: 'gallery.subgraphSurface', position: 'background',
      draw: ({ context: ctx, viewport }) => {
        const surface = (bounds: typeof frame, share: number) => {
          ctx.save()
          ctx.beginPath()
          ctx.roundRect(bounds.x, bounds.y, bounds.width, bounds.height, tokens.cornerRadius)
          ctx.clip()
          ctx.fillStyle = tokens.colors.canvasBackground
          ctx.fill()
          ctx.fillStyle = tokens.colors.nodeBody
          ctx.globalAlpha = share
          ctx.fill()
          ctx.globalAlpha = 1
          ctx.translate(bounds.x, bounds.y + header.layout.headerHeight)
          frameGrid.draw({ context: ctx, colors: tokens.colors, nodes: [], viewport: {
            x: 0, y: 0, width: bounds.width, height: bounds.height - header.layout.headerHeight, scale: viewport.scale,
          } })
          ctx.restore()
        }
        surface(frame, 1 / 3)
        if (nested) surface(inner, 2 / 3)
      },
    }, {
      id: 'gallery.subgraphFrame', position: 'foreground',
      draw: ({ context: ctx }) => {
        const box = (bounds: typeof frame, selection = false) => {
          ctx.strokeStyle = selection ? tokens.colors.nodeSelectedBorder : tokens.colors.nodeOutline
          ctx.lineWidth = selection ? canvasPaintTokens.group.selectedStroke : canvasPaintTokens.group.stroke
          ctx.beginPath()
          ctx.roundRect(bounds.x, bounds.y, bounds.width, bounds.height, tokens.cornerRadius)
          ctx.stroke()
          ctx.textBaseline = 'middle'
          if (selection) {
            const grip = canvasPaintTokens.frameResizeGrip
            const right = bounds.x + bounds.width - grip.inset
            const bottom = bounds.y + bounds.height - grip.inset
            ctx.beginPath()
            for (const length of [grip.length, grip.shortLength]) {
              ctx.moveTo(right - length, bottom)
              ctx.lineTo(right, bottom - length)
            }
            ctx.stroke()
          }
        }
        box(frame, picked)
        const up = scene.nodes.find((node) => node.id === 'up')!
        const sharp = scene.nodes.find((node) => node.id === 'sharp')!
        const entry = pinPosition(up, 'image', 'in')!
        const exit = pinPosition(sharp, 'image', 'out')!
        const pin = (x: number, y: number, label: string, inside: boolean) => {
          ctx.fillStyle = tokens.colors.canvasBackground
          ctx.strokeStyle = tokens.typeColors['IMAGE'] ?? tokens.colors.linkDefault
          ctx.lineWidth = canvasPaintTokens.group.selectedStroke
          ctx.beginPath()
          ctx.arc(x, y, tokens.pinRadius, 0, Math.PI * 2)
          ctx.fill()
          ctx.stroke()
          ctx.font = `${tokens.fontSize}px ${tokens.fontFamily}`
          ctx.textAlign = inside ? 'left' : 'right'
          ctx.fillStyle = tokens.colors.label
          ctx.fillText(label, x + (inside ? 10 : -10), y - 16)
          ctx.textAlign = 'left'
        }
        pin(frame.x, entry.y, 'image', true)
        pin(frame.x + frame.width, exit.y, 'image', false)
        if (nested) {
          box(inner)
          const inside = pinPosition(sharp, 'image', 'in')!
          pin(inner.x, inside.y, 'image', true)
          pin(inner.x + inner.width, exit.y, 'image', false)
        }
      },
    }])
    renderer.renderNow()
    canvas.dataset.ready = `subgraph-frames-${props.theme}`
    onCleanup(() => { renderer.dispose(); delete canvas.dataset.ready })
  })

  return <><figure class="dinkster-canvas-example">
    <div class="dinkster-actions">
      <ProductButton onClick={() => setOpened(!opened())}>{opened() ? 'Close' : 'Open in place'}</ProductButton>
      {props.id === 'selection' && <>
        <ProductButton onClick={() => setSelected(!selected())}>{selected() ? 'Clear selection' : 'Select frame'}</ProductButton>
        <ProductButton onClick={() => setMoved(!moved())}>{moved() ? 'Restore position' : 'Move frame'}</ProductButton>
        <ProductButton onClick={() => setResized(!resized())}>{resized() ? 'Restore size' : 'Resize frame'}</ProductButton>
      </>}
    </div>
    <div class="dinkster-canvas-example-stage">
      <canvas ref={canvas} role="img" aria-label={examples.find((example) => example.id === props.id)!.title} data-example={props.id} />
    </div>
    <figcaption class="dinkster-metadata">{opened() ? props.id === 'view' ? 'Closed node beside its opened frame' : 'Opened frame' : 'Closed node'}</figcaption>
  </figure><ProductScrollbar /></>
}

export function SubgraphFramesGallery(props: { registry: WidgetRegistry; theme: 'dark' | 'light' }) {
  return <For each={examples}>{(example) => <div>
    <h3>{example.title}</h3>
    <p class="dinkster-description">{example.caption}</p>
    <div class="dinkster-canvas-examples">
      <FrameExample id={example.id} registry={props.registry} theme={props.theme} open />
    </div>
  </div>}</For>
}
