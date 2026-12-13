import { For, Show, createEffect, createSignal, onCleanup, onMount } from 'solid-js'
import {
  asGraphDefId, asLineageId, asLinkId, asNodeId, asPortId, coreCommandRegistry,
  createLocalSession, documentResolver, parseDinksterSchema, planClearUnusedSlots, type NodeSchema, type WorkflowDocument,
} from '@dinkster/core'
import {
  CanvasRenderer, buildScene, canvasColorsForTheme, canvasTypePaintForTheme, createRegistryPainter,
  defaultTokens, problemBadge, PROBLEM_WARNING_BADGE, type WidgetMeasure,
} from '@dinkster/canvas'
import { createWidgetRegistry, registerCoreWidgets, widgetRegistrationDoors } from '@dinkster/widgets'
import flowSchemas from '../../core/test/fixtures/flow_schemas.json'
import { deriveProblemProjection } from '../../app/src/problem-display.js'
import { problemBoxLines, problemBoxRows } from '../../app/src/problem-box.js'
import { ProblemBox, type ProblemBoxViewLine } from '../src/index.js'

const parsed = parseDinksterSchema('dinkster.utilities.unpack', flowSchemas['dinkster.utilities.unpack'] as never).schema!
const unpack = { ...parsed, body: parsed.body.map(row => row.kind === 'input' && row.id === 'count'
  ? { ...row, listCountOf: 'list' } : row) }
const source: NodeSchema = { ...parsed, type: 'gallery.list', displayName: 'List', body: [
  { kind: 'output', id: 'list', type: { kind: 'list', element: { kind: 'concrete', name: 'INT' } } },
] }
const sink = parseDinksterSchema('dinkster.utilities.has_value', flowSchemas['dinkster.utilities.has_value'] as never).schema!
const resolve = (type: string) => type === unpack.type ? unpack : type === source.type ? source : type === sink.type ? sink : undefined
const states = ['drop'] as const
type State = typeof states[number]

function CountEstimateCard(props: { state: State; theme: 'dark' | 'light'; width: number }) {
  let canvas!: HTMLCanvasElement
  let frame!: HTMLDivElement
  const document: WorkflowDocument = { format: 'dinkster-workflow', formatVersion: 1, lineage: asLineageId('gallery'),
    root: asGraphDefId('root'), graphs: { root: { id: asGraphDefId('root'), name: 'Root', nextOrdinal: 1, nets: {}, reroutes: {},
      nodes: { list: { id: asNodeId('list'), type: source.type, values: {} },
        unpack: { id: asNodeId('unpack'), type: unpack.type, values: { count: 3 } },
        ...(props.state === 'drop' ? { sink: { id: asNodeId('sink'), type: sink.type, values: {} } } : {}) },
      links: { l: { id: asLinkId('l'), from: { node: asNodeId('list'), port: asPortId('list') },
        to: { node: asNodeId('unpack'), port: asPortId('list') } },
        ...(props.state === 'drop' ? { excess: { id: asLinkId('excess'), from: { node: asNodeId('unpack'), port: asPortId('items.2') },
          to: { node: asNodeId('sink'), port: asPortId('value') } } } : {}) } } },
    view: { graphs: { root: { nodes: { list: { position: { x: 16, y: 16 }, size: { width: 160, height: 0 } },
      unpack: { position: { x: 240, y: 16 }, size: { width: 280, height: 0 } },
      sink: { position: { x: 600, y: 120 }, size: { width: 160, height: 0 } } } } } } }
  const session = createLocalSession(document, coreCommandRegistry([], resolve), { schemaResolverFor: doc => documentResolver(doc, resolve) })
  const [revision, setRevision] = createSignal(0)
  const [placement, setPlacement] = createSignal({ x: 240, y: 0, width: 280 })
  const [problemHeight, setProblemHeight] = createSignal(0)
  const [shrinkLines, setShrinkLines] = createSignal<readonly ProblemBoxViewLine[]>([])
  const estimates = () => ({ kind: 'estimate' as const, count: 1, sources: ['last-run'] as const })
  const isProblem = () => shrinkLines().length > 0
  const registry = createWidgetRegistry()
  registerCoreWidgets(widgetRegistrationDoors(registry))
  createEffect(() => {
    revision()
    const tokens = { ...defaultTokens, ...canvasTypePaintForTheme(props.theme), colors: canvasColorsForTheme(props.theme) }
    const context = canvas.getContext('2d')!
    context.font = `${tokens.fontSize}px ${tokens.fontFamily}`
    const widgetMeasure: WidgetMeasure = spec => {
      const kind = registry.kind(spec.widgetType)
      const view = registry.viewsFor(spec.widgetType).find(view => view.id === kind?.defaultView(spec))
      return view ? { viewId: view.id, rows: view.measure(spec).rows } : undefined
    }
    const scene = buildScene({ document: session.doc, graphId: 'root', resolve: documentResolver(session.doc, resolve),
      tokens, measure: text => context.measureText(text).width, widgetMeasure, listCountEstimateOf: estimates })
    const node = scene.nodes.find(node => node.id === 'unpack')!
    if (props.state === 'drop') {
      const problems = deriveProblemProjection({ document: session.doc, diagnostics: scene.diagnostics,
        graphId: 'root', instancePath: [] }).nodes['unpack'] ?? []
      setShrinkLines(problemBoxLines(problems, problemBoxRows(node), row => row).map(line => ({
        key: line.key, kind: line.kind, message: line.message,
        actions: line.actions.map(id => ({ id, label: 'Clear unused slots' })),
      })))
    }
    const width = props.state === 'drop' ? Math.min(800, props.width) : 560
    const scale = width / (props.state === 'drop' ? 800 : 560)
    const y = (node.y + node.layout.height) * scale + 24
    setPlacement({ x: node.x * scale, y, width: node.layout.width * scale })
    const height = y + (isProblem() ? problemHeight() : 0) + 24
    canvas.style.width = `${width}px`
    canvas.style.height = `${height}px`
    frame.style.height = `${height}px`
    const renderer = new CanvasRenderer(canvas, tokens, createRegistryPainter(registry))
    renderer.setReducedMotion(true)
    renderer.setGridVisible(false)
    renderer.setViewport({ x: 0, y: 0, scale })
    renderer.setScene(scene)
    if (isProblem()) renderer.setBadges({ unpack: [problemBadge(PROBLEM_WARNING_BADGE, 1)] })
    renderer.renderNow()
    canvas.dataset.ready = `count-estimate-${props.state}-${props.theme}`
    onCleanup(() => {
      delete canvas.dataset.ready
      renderer.dispose()
    })
  })
  return <figure class="dinkster-canvas-example" data-testid={`count-estimate-${props.state}`}>
    <div ref={frame} class="dinkster-canvas-example-stage" data-fixed-surfaces="true">
      <canvas ref={canvas} role="img" aria-label={`Unpack estimate ${props.state}`} />
      <Show when={isProblem()}><ProblemBox nodeId="unpack" label="Problems of Unpack"
        x={placement().x} y={placement().y} minWidth={placement().width} maxWidth={placement().width}
        lines={props.state === 'drop' ? shrinkLines() : [{ key: 'count', kind: 'warning',
          message: 'Unpack expected 3 items; this run returned 85.', actions: [] }]}
        onAction={(_, action) => {
          if (action !== 'clear-unused-slots') return
          const planned = planClearUnusedSlots(session.doc, documentResolver(session.doc, resolve), 'root', ['unpack'], [],
            { estimateOf: estimates })
          if (planned.ok && planned.invocation && session.dispatch(planned.invocation).ok) setRevision(value => value + 1)
        }}
        ref={element => {
          const observer = new ResizeObserver(() => setProblemHeight(element.getBoundingClientRect().height))
          observer.observe(element)
          onCleanup(() => observer.disconnect())
        }} /></Show>
    </div>
    <figcaption class="dinkster-metadata">{shrinkLines().length > 0
          ? '1 estimated, 3 stored: the wired third output stays dimmed and gives nothing. Clear unused slots removes it and its wire.'
          : 'Unused output and wire cleared; 3 stays stored. This gallery does not run the downstream node.'}</figcaption>
  </figure>
}

export function CountEstimatesGallery(props: { theme: 'dark' | 'light' }) {
  let container!: HTMLDivElement
  const [width, setWidth] = createSignal(800)
  onMount(() => {
    const observer = new ResizeObserver(() => setWidth(container.clientWidth - 2))
    observer.observe(container)
    onCleanup(() => observer.disconnect())
  })
  return <div ref={container} class="dinkster-canvas-examples"><For each={states}>{state =>
    <CountEstimateCard state={state} theme={props.theme} width={width()} />}</For></div>
}
