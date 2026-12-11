import { ProductScrollbar } from '../src/scroll.js'
import { For, createEffect, createSignal, onCleanup, onMount } from 'solid-js'
import { registerCatalog } from '@dinkster/core'
import {
  canvasColorsForTheme,
  canvasTypePaintForTheme,
  defaultTokens,
  drawMinimapGraph,
  drawMinimapOverlay,
  type DesignTokens,
} from '@dinkster/canvas'
import english from '../../app/src/locales/en.json'
import {
  CanvasCornerControls,
  CanvasViewControls,
  MINIMAP_SWITCHES,
  type CanvasCornerMenu,
} from '../../app/src/CanvasChrome.js'
import { GRAPH_EDITOR_KIND } from '../../app/src/editors.js'
import { createCoreLensRegistry } from '../../app/src/lenses.js'
import { WorkflowQueueControl } from '../../app/src/WorkflowQueueControl.js'
import type { LineageId } from '@dinkster/core'

/**
 * A real 19-node test graph captured from the editor, with the camera the
 * capture had: what the corner minimap overviews.
 */
const scene = {
  viewport: { x: -50.1, y: 268.4, scale: 0.374 },
  stage: { width: 1074, height: 794 },
  nodes: [
    [0, 40, 246, 443], [0, -140, 344, 111], [420, 0, 157, 111], [420, 220, 144, 215], [420, 560, 235, 87],
    [800, 20, 148, 55], [1120, 120, 148, 111], [800, 560, 203, 113], [1480, -60, 145, 107], [1480, 140, 168, 55],
    [1800, 140, 168, 55], [2120, 140, 148, 55], [2440, 100, 156, 107], [2800, 100, 168, 111], [3140, 60, 219, 235],
    [1480, 360, 156, 107], [1480, 620, 745, 349], [1800, -60, 210, 85], [2120, -60, 222, 85],
  ].map(([x, y, width, height]) => ({ x: x!, y: y!, width: width!, height: height! })),
  groups: [
    { x: 380, y: -70, width: 340, height: 820 },
    { x: 2400, y: 10, width: 1080, height: 330 },
  ],
  links: ([
    [344, -44, 0, 110, 'INT'], [246, 416, 420, 44, 'INT'], [577, 96, 800, 60, 'dev.image'],
    [948, 60, 1120, 160, 'dev.image'], [564, 290, 1120, 186, 'dev.image'], [655, 600, 800, 600, 'IMAGE'],
    [1268, 160, 1480, -20, 'dev.image'], [1268, 160, 1480, 180, 'dev.image'], [1648, 180, 1800, 180, 'list<dev.image>'],
    [1968, 180, 2120, 180, 'dev.image'], [2268, 180, 2440, 140, 'dev.image'], [2596, 140, 2800, 144, 'STRING'],
    [2968, 196, 3140, 208, 'STRING'], [1268, 160, 1480, 400, 'dev.image'], [1268, 160, 1480, 846, 'dev.image'],
    [1625, -20, 1800, -16, 'FLOAT'], [2010, 10, 2120, -16, 'FLOAT'],
  ] as const).map(([x1, y1, x2, y2, typeName]) => ({ from: { x: x1, y: y1 }, to: { x: x2, y: y2 }, typeName })),
}

const lenses = createCoreLensRegistry().list()

const defaultSwitches: Readonly<Record<string, boolean>> = {
  ...Object.fromEntries(MINIMAP_SWITCHES.map((item) => [item.id, true])),
  bookmarks: true,
}

function minimapTokens(): DesignTokens {
  const theme = document.documentElement.dataset['theme'] === 'light' ? 'light' : 'dark'
  return { ...defaultTokens, colors: canvasColorsForTheme(theme), ...canvasTypePaintForTheme(theme) }
}

function paintMinimap(canvas: HTMLCanvasElement, switches: Readonly<Record<string, boolean>>, hovered: boolean): void {
  const dpr = window.devicePixelRatio || 1
  const width = canvas.clientWidth
  const height = canvas.clientHeight
  if (width === 0 || height === 0) return
  canvas.width = Math.round(width * dpr)
  canvas.height = Math.round(height * dpr)
  const context = canvas.getContext('2d')!
  context.resetTransform()
  context.scale(dpr, dpr)
  const tokens = minimapTokens()
  const viewport = { ...scene.viewport, canvasWidth: scene.stage.width, canvasHeight: scene.stage.height }
  const tf = drawMinimapGraph(context, {
    width,
    height,
    tokens,
    nodes: scene.nodes,
    groups: switches['groups'] === false ? [] : scene.groups,
    links: switches['noodles'] === false ? [] : scene.links,
    nodeColors: switches['nodes'] !== false,
    linkColors: switches['nodes'] !== false,
    viewport,
  })
  if (tf) drawMinimapOverlay(context, tf, { width, height, tokens, viewport, hovered })
}

interface CornerExample {
  readonly id: string
  readonly caption: string
  readonly size: 'small' | 'medium' | 'large'
  readonly visible: boolean
  readonly menu?: CanvasCornerMenu
  readonly switches?: Readonly<Record<string, boolean>>
}

const corners: readonly CornerExample[] = [
  { id: 'small', size: 'small', visible: true, caption: 'Small, the default size. The bar is as wide as its buttons and right-justified under the minimap.' },
  { id: 'medium', size: 'medium', visible: true, caption: 'Medium: the bar keeps its width.' },
  { id: 'large', size: 'large', visible: true, caption: 'Large: the bar keeps its width.' },
  { id: 'hidden', size: 'large', visible: false, caption: 'Minimap hidden: the same bar, its switch off.' },
  { id: 'settings', size: 'large', visible: true, menu: 'minimap', caption: 'The minimap settings, opened by the arrow beside the minimap switch, straight above the bar and over the dimmed minimap. Colors is on by default.' },
  { id: 'quiet', size: 'large', visible: true, switches: { ...defaultSwitches, nodes: false }, caption: 'Colors off: the quiet minimap, with no node or link colours and no title lines.' },
  { id: 'zoom', size: 'large', visible: true, menu: 'zoom', caption: 'The zoom menu, opened by the percentage, above the bar. Its top row is drawn like a node number row: minus and plus step the zoom and leave the menu open, and pressing the number types one. Zoom in and Zoom out also leave it open; Reset to 100% closes it.' },
]

/**
 * Closes a cell's open menu on Escape from inside the cell or a press outside
 * the menu and the button that opened it, as the editor does.
 */
function dismissOnOutside(cell: () => HTMLElement | undefined, isOpen: () => boolean, inside: string, close: () => void): void {
  createEffect(() => {
    if (!isOpen()) return
    const onPointerDown = (event: PointerEvent): void => {
      const within = (item: EventTarget): boolean => item instanceof Element && item.matches(inside) && cell()?.contains(item) === true
      if (!event.composedPath().some(within)) close()
    }
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape' && cell()?.contains(document.activeElement) === true) close()
    }
    window.addEventListener('pointerdown', onPointerDown, true)
    window.addEventListener('keydown', onKeyDown)
    onCleanup(() => {
      window.removeEventListener('pointerdown', onPointerDown, true)
      window.removeEventListener('keydown', onKeyDown)
    })
  })
}

function CornerExampleCard(props: { readonly example: CornerExample }) {
  const [switches, setSwitches] = createSignal(props.example.switches ?? defaultSwitches)
  const [visible, setVisible] = createSignal(props.example.visible)
  const [wiresShown, setWiresShown] = createSignal(true)
  const [menu, setMenu] = createSignal(props.example.menu)
  const [zoom, setZoom] = createSignal(scene.viewport.scale)
  const [hovered, setHovered] = createSignal(false)
  let minimap: HTMLCanvasElement | undefined
  let figure: HTMLElement | undefined
  dismissOnOutside(() => figure, () => menu() !== undefined, '.minimap-menu, .canvas-zoom-menu, [data-testid="minimap-settings"], [data-testid="canvas-zoom-level"]', () => setMenu(undefined))
  onMount(() => {
    createEffect(() => {
      const current = switches()
      const pointerOver = hovered()
      if (visible() && minimap) paintMinimap(minimap, current, pointerOver)
    })
  })
  return (
    <><figure ref={figure} class="dinkster-canvas-example" data-testid={`canvas-chrome-corner-${props.example.id}`}>
      <div class="dinkster-canvas-example-stage dinkster-canvas-chrome-stage" data-shape="tall">
        <CanvasCornerControls
          size={props.example.size}
          minimapVisible={visible()}
          namedWires={{ scope: props.example.id, shown: wiresShown(), disabled: false, onToggle: () => { setWiresShown((value) => !value); return undefined } }}
          settings={switches()}
          zoom={zoom()}
          menu={menu()}
          shortcuts={{ zoomIn: 'alt+=', zoomOut: 'alt+-' }}
          minimapRef={(element) => {
            minimap = element
            element.addEventListener('pointerenter', () => setHovered(true))
            element.addEventListener('pointerleave', () => setHovered(false))
          }}
          onToggleMinimap={() => setVisible((value) => !value)}
          onToggleSetting={(id) => setSwitches((value) => ({ ...value, [id]: !value[id] }))}
          onOpenMenu={setMenu}
          onCloseMenu={() => setMenu(undefined)}
          onFit={() => setZoom(scene.viewport.scale)}
          onZoomBy={(factor) => setZoom((value) => Math.min(4, Math.max(0.05, value * factor)))}
          onZoomTo={(scale) => setZoom(Math.min(4, Math.max(0.05, scale)))}
        />
      </div>
      <figcaption class="dinkster-metadata">{props.example.caption}</figcaption>
    </figure><ProductScrollbar /></>
  )
}

interface ViewExample {
  readonly id: string
  readonly caption: string
  readonly lens: string
  readonly count?: number
  readonly menu?: 'view' | 'lens'
}

const views: readonly ViewExample[] = [
  { id: 'standard', lens: 'standard', caption: 'Standard lens: the view button shows the workflow icon; the lens button names the lens.' },
  { id: 'results', lens: 'data', caption: 'Another lens on: the lens button names it in the accent color.' },
  { id: 'app-inputs', lens: 'exposure', count: 3, caption: 'App inputs: the lens button counts the fields and previews App view shows.' },
  { id: 'view-menu', lens: 'standard', menu: 'view', caption: 'The view menu: Graph and App.' },
  { id: 'lens-menu', lens: 'data', menu: 'lens', caption: 'The lens menu: an icon and a name per lens, and the one shortcut.' },
]

function ViewExampleCard(props: { readonly example: ViewExample }) {
  const [lens, setLens] = createSignal(props.example.lens)
  const [menu, setMenu] = createSignal(props.example.menu)
  const [view, setView] = createSignal(GRAPH_EDITOR_KIND)
  let figure: HTMLElement | undefined
  dismissOnOutside(() => figure, () => menu() !== undefined, '.canvas-view-controls', () => setMenu(undefined))
  const active = () => lenses.find((item) => item.id === lens()) ?? lenses[0]!
  return (
    <><figure ref={figure} class="dinkster-canvas-example" data-testid={`canvas-chrome-view-${props.example.id}`}>
      <div class="dinkster-canvas-example-stage dinkster-canvas-chrome-stage" data-shape={props.example.menu === undefined ? 'bar' : 'top'}>
        <div class="dinkster-canvas-chrome-toolbar">
          <CanvasViewControls
            drilled={false}
            disabled={false}
            activeView={view()}
            appViewEnabled
            activeLens={active()}
            activeLensCount={lens() === 'exposure' ? props.example.count : undefined}
            lenses={lenses}
            viewMenuOpen={menu() === 'view'}
            lensMenuOpen={menu() === 'lens'}
            onToggleViewMenu={() => setMenu((value) => value === 'view' ? undefined : 'view')}
            onToggleLensMenu={() => setMenu((value) => value === 'lens' ? undefined : 'lens')}
            onSelectView={(kind) => { setView(kind); setMenu(undefined) }}
            onSelectLens={(id) => { setLens(id); setMenu(undefined) }}
          />
        </div>
      </div>
      <figcaption class="dinkster-metadata">{props.example.caption}</figcaption>
    </figure><ProductScrollbar /></>
  )
}

const runs = [
  { id: 'ready', canQueue: true, caption: 'Run is the add button on its opaque teal fill; the runs list beside it is the ordinary neutral button, joined to Run as one bar.' },
  { id: 'off', canQueue: false, caption: 'With nothing to run, Run takes the unavailable button look. The runs list still works and keeps its look.' },
] as const

function RunExampleCard(props: { readonly example: (typeof runs)[number] }) {
  return (
    <><figure class="dinkster-canvas-example" data-testid={`canvas-chrome-run-${props.example.id}`}>
      <div class="dinkster-canvas-example-stage dinkster-canvas-chrome-stage" data-shape="bar">
        <div class="dinkster-canvas-chrome-toolbar" data-side="right">
          <WorkflowQueueControl
            owner={{ id: `gallery-${props.example.id}`, title: 'Workflow', lineage: 'gallery' as LineageId }}
            executions={[]}
            canQueue={props.example.canQueue}
            onQueue={() => undefined}
            onOpenExecution={() => undefined}
          />
        </div>
      </div>
      <figcaption class="dinkster-metadata">{props.example.caption}</figcaption>
    </figure><ProductScrollbar /></>
  )
}

/** The app's canvas corner the top-left view bar and Run, drawn over a piece of canvas. */
export function CanvasChromeGallery() {
  registerCatalog('en', english)
  let root: HTMLDivElement | undefined
  onMount(() => requestAnimationFrame(() => { if (root) root.dataset['ready'] = 'true' }))
  return (
    <div ref={root} class="dinkster-canvas-examples" data-testid="canvas-chrome-gallery">
      <For each={corners}>{(example) => <CornerExampleCard example={example} />}</For>
      <For each={views}>{(example) => <ViewExampleCard example={example} />}</For>
      <For each={runs}>{(example) => <RunExampleCard example={example} />}</For>
    </div>
  )
}
