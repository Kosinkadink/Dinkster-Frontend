import { For, Show, createEffect, createSignal, onCleanup, onMount } from 'solid-js'
import {
  registerCatalog,
  type Json,
  type WidgetRegistry,
  type WidgetSpec,
} from '@dinkster/core'
import english from '../../app/src/locales/en.json'
import {
  CanvasRenderer,
  canvasColorsForTheme,
  canvasTypePaintForTheme,
  canvasPaintTokens,
  createRegistryPainter,
  defaultTokens,
  previousCanvasTypePaint,
  drawMinimap,
  hitTestBadge,
  linkControlOffset,
  sceneVisualBounds,
  type BadgeHit,
  type DesignTokens,
  type TextMeasurer,
  type WidgetMeasure,
} from '@dinkster/canvas'
import {
  createWidgetRegistry,
  registerCoreWidgets,
  widgetRegistrationDoors,
} from '@dinkster/widgets'
import {
  canvasGalleryPages,
  galleryWidgetInputs,
  createCanvasGalleryFixture,
  type CanvasGalleryFixture,
  type CanvasGalleryPage,
} from '../../canvas/gallery/fixtures.js'
import { earlierWidgetRows } from '../../canvas/gallery/earlier-widget-rows.js'
import {
  earlierRowSummaries,
  rowSummaryFocusSchema,
  rowSummaryReadouts,
} from '../../canvas/gallery/row-summaries.js'
import {
  ProductButton,
  ProductDialog,
  ProductField,
  ProductLink,
  ProductPanel,
  ProductSelect,
  ProductSection,
  ProductTextInput,
  ProductTooltip,
  TooltipController,
  type ProductNavigationGroup,
} from '../src/index.js'
import { NodeLookGallery } from './node-look.js'
import { ColorEditingGallery } from './color-editing.js'
import {
  MARGIN,
  NODE_WIDTH,
  RowEditingExample,
  RowEditingGallery,
  SIDE_ROOM,
} from './row-editing.js'
import { InNodeEditorsGallery } from './in-node-editors.js'
import { RowStatesGallery } from './row-states.js'
import { EditorChoicePlacementGallery } from './editor-choice-placement.js'
import { RowAutomaticGallery } from './row-automatic.js'
import { RowListsGallery } from './row-lists.js'
import { BoundaryTreeGallery } from './boundary-tree.js'
import { SubgraphFramesGallery } from './subgraph-frames.js'
import { SaveTargetBoxGallery } from './save-target-box.js'
import { LookupsGallery } from './lookups.js'
import { ProblemBoxGallery } from './problem-box.js'
import { FixesNoticeGallery } from './fixes-notice.js'
import { RowFilePreviewsGallery } from './row-file-previews.js'
import { ExposureRowsGallery } from './exposure-rows.js'

type Theme = 'dark' | 'light'

const pageGroups: readonly (readonly [string, readonly CanvasGalleryPage[]])[] =
  [
    [
      'Nodes',
      [
        'anatomy',
        'boxes',
        'lines',
        'idle-outline',
        'titles',
        'titles-content',
        'title-suffix',
        'node-look',
        'previews',
        'badges',
      ],
    ],
    [
      'Tabs and states',
      ['tabs', 'tabs-content', 'states', 'run-editable', 'run-frozen'],
    ],
    [
      'Rows',
      [
        'widgets',
        'core-rows',
        'declaration-rows',
        'row-editing',
        'row-states',
        'exposure-rows',
        'row-automatic',
        'row-lists',
        'lookups',
        'color-editing',
        'save-target-box',
        'collection-rows',
        'editor-rows',
        'row-summaries',
        'row-file-previews',
        'in-node-editors',
        'editor-choice-placement',
        'widget-driven',
        'widget-offered',
        'widget-companions',
        'widget-taps',
        'widget-states',
        'text-boxes',
      ],
    ],
    ['Wires', ['types', 'structure', 'wire-looks']],
    ['Subgraphs', ['boundary', 'boundary-names', 'boundary-tree', 'subgraph-icon', 'subgraph-frames']],
    ['Flow nodes', ['switch-primitive', 'small-flow-nodes', 'type-conflict']],
    ['Problems with fixes', ['problem-box', 'fixes-notice']],
    ['Zoom', ['zoom', 'zoom-content', 'zoom-overview', 'minimap']],
  ]

const pageOrder = pageGroups.flatMap(([, pages]) => pages)

const pageLabel = (id: CanvasGalleryPage) =>
  canvasGalleryPages.find(([page]) => page === id)![1]

/** A page's own link; the gallery reads it back when the page opens. */
export const canvasPageHref = (id: CanvasGalleryPage) => `?page=${id}#canvas`

/** The Canvas pages under their headings, for the gallery's side list. */
export const canvasNavigationGroups: readonly ProductNavigationGroup[] =
  pageGroups.map(([label, pages]) => ({
    label,
    items: pages.map((id) => ({
      label: pageLabel(id),
      href: canvasPageHref(id),
    })),
  }))

const parsePage = (search: string) => {
  const id = new URLSearchParams(search).get('page')
  return pageOrder.find((page) => page === id)
}

// The selected page is kept in the address, so a page can be linked.
const [canvasPage, setCanvasPageSignal] = createSignal<CanvasGalleryPage>(
  parsePage(window.location.search) ?? 'anatomy',
)
export { canvasPage }

const writePageToAddress = (id: CanvasGalleryPage) => {
  const url = new URL(window.location.href)
  url.searchParams.set('page', id)
  window.history.replaceState(window.history.state, '', url)
}

/** Opens a page from its link (`?page=<id>#canvas`); unknown ids are ignored. */
export function selectCanvasPage(href: string) {
  const id = parsePage(href.slice(0, href.indexOf('#') >>> 0))
  if (id === undefined) return
  setCanvasPageSignal(id)
  writePageToAddress(id)
}

/** One plain sentence per page on what to look at. */
const pageNotes: Record<CanvasGalleryPage, string> = {
  anatomy:
    'The parts of a node: title bar with its minimize arrow, pins, value rows, a section open and closed, a subgraph node with its mark, and a node whose type is missing.',
  lines:
    'A shared line starts folded, with wired pins gathered at its ends. Unfolded, each field has its own row and pins beside a grouping rail. The last card shows the proposed pin list and Unfold action; these examples show the look, not working fold controls.',
  boxes:
    'Sections, groups and choices drawn as boxes. A closed box shows how many rows it holds and marks a changed value with a dot. Its row carries the pins of the fields inside it, pressed together, at most three on a side with wired pins first; an unwired input is hollow, and a fourth wire ends on the last pin drawn. A wire held over a closed box names the field it would reach. Opening or closing a box moves neither its name nor any row above it. A member of a group that can be reordered has a grip: dragging it shows where the member would land and dims it in place, and its menu has Move up and Move down. A stored member of a group the user grows has a remove cross; at the fewest members it stays dimmed, and offered members have none.',
  'idle-outline':
    'The outline of a node at rest, hovered and selected; hovering adds dots at the ends of the rows.',
  titles:
    'A title that does not fit ends in an ellipsis instead of squeezing its letters, drawn at 75 percent zoom.',
  'titles-content': 'The same titles at 50 percent zoom.',
  'problem-box':
    'A problem outlines its row; the node\'s Error or Warning tab counts the causes and opens one box under the node with each problem and, where one exists, the action that leads to it. Point at a line to light its row.',
  'title-suffix':
    'A node\'s declared title suffix, worked out from its values ("20 steps, euler"), one space after the title in the row names\' dim regular type: beside a pack title, beside a renamed title, cut first on a narrow node ("20 steps with the euler sampler"), and on a minimized node.',
  'node-look':
    'The same nodes in the original look and in the flat-title look the owner chose.',
  'fixes-notice':
    'The one quiet line that reports the small fixes the editor made by itself, with Review, one Undo and a cross, and the status bar count after it is dismissed. Every card works: Review, Undo, Redo adjustments, the cross and the count can be used.',
  previews:
    'Every node that can show a preview has a "Preview" caption row: before a picture, with one (open, and folded with the caption under the pointer), loading, failed, cached and worked out before running, and a text result open and folded. A minimized node keeps the caption folded while it has a picture or a text result; its caption opens the picture at its open height.',
  badges: 'Every badge on a node, and the toolbar above a selected node.',
  tabs: 'Tabs above a node say what it is and tabs below say what happened, 3 px off the node and flush with its edges, drawn at 75 percent zoom; only the subgraph mark stays in the title bar. Icons: Queued clock, Running play, Finished check, Cached database, Skipped ban, Failed and Error circle-x, Unavailable unplug, Warning triangle-alert, Blocked lock, children list-tree, Log scroll-text, iteration repeat, Muted volume-x, Bypassed forward, Deprecated archive, subgraph framed workflow.',
  'tabs-content': 'The same tabs at 50 percent zoom.',
  states:
    'Every state a node can show: hover, selection, run states, problems, mode, color, a new title, minimized, the minimize arrow under the pointer and a bad value.',
  'run-editable':
    'While a workflow is being edited, only running and failed nodes are marked.',
  'run-frozen':
    'A finished run marks every node with its state, in a tab under the node.',
  widgets:
    'One row of every widget kind, with its default value; After raises the rows that open an editor and puts a color in an inset field.',
  'core-rows':
    'Number, text, toggle, choice, color and file rows with set, empty and long values.',
  'declaration-rows':
    'Read-only fields keep their contrast and show a lock; disabled fields are quiet without active fills. When both flags apply, disabled paint keeps the read-only lock. Declaration notes keep one quiet line, including unknown and empty text. Long and multiline text ellipsizes without stretching the row. Shared lines divide the visible fields, worded buttons and notes equally with a 4 px gap.',
  'row-editing':
    'Number, single-line text and seed rows become their own field when clicked, with their limits beside the node.',
  'row-states':
    'What a row shows when a finished run proved that nothing arrives, for a skipped node, while a wired value is not known, for a promoted field, and the control at the end of the side part that switches how a field is drawn. Ready, disabled and busy Buttons keep the shared keyboard outline, with host and declaration reasons beside disabled rows.',
  'exposure-rows':
    'Exposure ticks have their own slot after the field controls. Ordinary Graph rows keep their full width.',
  'row-automatic':
    'A number whose value is automatic: closed, opened, stepped, while a lookup loads, and when it cannot be worked out.',
  'row-lists':
    'A choice, and a list a pack fills from a lookup, open one filtered list in their own row: the value becomes the filter, a check marks the stored option and the grey highlight the candidate. Opening, filtering, refreshing or Tab never changes the stored value; only Enter or a click picks. Model and media fields are asset fields and keep their own editor; a list of plain names is what a pack\'s own dropdown shows.',
  lookups:
    'Fields and notes a pack fills from a declared lookup, in every state, worked out by the production elaboration and drawn by the production renderer. Only an answer for exactly the current arguments is used; a closed row always shows its stored value, and nothing a lookup gives is ever stored.',
  'color-editing':
    'A color row becomes its own field when clicked, with a picker under it and what Enter stores beside it. Nothing is stored until the field is left. The saved color is a line in the side part beside the field, read here as the tooltip asked for, while the draft differs from it; nothing marks it by the name.',
  'save-target-box':
    'A save target row opens a box under it with the mount dropdown and the filename prefix. Nothing is stored until the box is left; Escape keeps the stored target.',
  'collection-rows':
    'Multi-choice, list and curve rows; After raises the rows that open an editor and draws the curve in its row.',
  'editor-rows':
    'Every row that opens an editor, chosen and empty; After raises each with an icon for its kind and says what an empty one asks for. On a narrow node an empty row keeps its label whole and cuts what it asks for first.',
  'row-summaries':
    'What a closed row shows for its value, for the 15 kinds of field: empty or initial, set, and in a node too narrow for the whole value. Lists show values in stored order and then how many more, or only the count when not even one fits; a color keeps its square and code; Markdown shows its first line and how many lines it has; crop regions and video edits fall back to shorter forms. The save target row keeps its mount and last path segment when the full prefix does not fit. Rows that only open an editor say what they open. Resolution preview is removed by the node rewrite, where a note replaces it, and is shown unchanged. Pointing at a row lists its whole value, below. Known after a run and Nothing come from the row looks work and are not drawn here yet.',
  'in-node-editors':
    'The audio recorder, webcam, 3D viewer, image comparison, camera angle and curve fold out inside the node under their editor button row, and the rows below move down; clicking the row again folds them back. A folded row says what the editor holds. A palette is a group of color rows: it grows as colors are added and shows a limit only when its group declares one.',
  'editor-choice-placement':
    'Curve and Save target share the ordinary choice list. It opens outside the editor, flips above when needed, and stays inside the canvas.',
  'row-file-previews':
    'Closed file rows use the shared preview loader and production node renderer. The stored values, incoming values, empty fields and narrow fallbacks below never open an editor or change the document.',
  'widget-driven':
    'A wired row is dimmed and keeps its own widget look, with its stored value struck through until its arriving value is known.',
  'widget-offered':
    'Rows a node offers but does not have yet are dimmed until they are added.',
  'widget-companions':
    'A value passed down a wire has the same look before and after a run. Teal marks a recorded value that is no longer proven current.',
  'widget-taps':
    'A field feeds another node through a pin at the right end of its row: at rest, pointed at, with a wire dragged toward it and wired, beside each kind of row, and a row kept dimmed for its wire when it is no longer part of the node.',
  'widget-states':
    'One widget kind in its default, hovered, offered, invalid and empty states; choose the kind above.',
  'text-boxes':
    'Each text box keeps its own height, set by dragging the short bar on its bottom edge; text that does not fit shows the quiet scrollbar. The middle node shows the bar under the pointer; the right one was made taller by its own edge, which sizes only its last box.',
  types:
    'The color of each data type on its pins and wires, and the pin of an input that accepts a list before and after its type is matched.',
  structure:
    'What is drawn between nodes: groups, reroutes, notes and net tags.',
  boundary:
    "The panels at the edges of a subgraph entered through its node. The Inputs panel carries that node's fields, which it sends down their wires; strength and the edge dropdown are shown on the node without a wire and carry the subgraph icon.",
  'boundary-names':
    "The names on a subgraph's panels and on its collapsed node; After shows ids as written.",
  'boundary-tree':
    "The Boundary panel lists a subgraph node's rows as one ordered tree: rows, lines of fields, sections and whole groups and choices, in the order the node draws them, with the selected row's settings in the fixed area below. Click a row to select it, a section's arrow to open or close it.",
  zoom: 'Three nodes at 75 percent, the smallest zoom that still draws controls.',
  'zoom-content':
    'The same nodes at 30 percent, where text stays and controls are hidden.',
  'zoom-overview':
    'The same nodes just below 30 percent, where the canvas draws its overview.',
  minimap:
    'The minimap: nodes outlined by state, a bypassed node, wires in their type colors, groups, and the frame of the visible area.',
  'switch-primitive':
    'Switch and Primitive as ordinary nodes, in every state of the design: a Switch picks one of its named branches for each subgraph node, and a Primitive holds a value with its limits as its own fields.',
  'subgraph-icon':
    'Every place the canvas draws the subgraph icon, a workflow in a frame, at the 14 px it is drawn at 100 percent: the mark in a subgraph node\'s title alone and with a count, the cyan mark on a field shown on the subgraph node, and the Create subgraph button on the toolbox over two plain nodes, which one selected subgraph node does not show. The title mark sits as far from the node\'s right edge as from the top and bottom of the title bar.',
  'subgraph-frames':
    'A gallery proposal, not the working editor: a subgraph opened on its parent canvas, with edge pins and editable nodes inside. The controls below switch the pictured states without changing a workflow.',
  'small-flow-nodes':
    'Or else, Has value, Only if and hand-count Unpack as ordinary nodes: they let a graph deal with nothing on purpose. A value on a wire is not painted by the canvas, so each caption names the values. A skipped node shows the Skipped state the canvas draws today, and a node that was not run shows no state, as today.',
  'wire-looks':
    'Every look a wire has. A dashed wire means only that it may carry nothing; every other wire, including one being dragged, is solid. A wire whose source is switched off is faded.',
  'type-conflict':
    'Inputs that must share one type but are fed two different types: an error on the node, its wires and in Problems, and a refusal before the run. By hand such a wire is not accepted.',
}

/** A look an example is drawn in; a page with two or more shows them side by side. */
interface Variant {
  readonly id: string
  readonly caption: string
  readonly tokens: (tokens: DesignTokens, theme: Theme) => DesignTokens
  readonly boundaryNames?: 'current' | 'ids'
  /** Widget views the look draws with, when not the product's own. */
  readonly registry?: (registry: WidgetRegistry) => WidgetRegistry
}

const current: Variant = { id: 'current', caption: '', tokens: (t) => t }
const rowsBefore: Variant = {
  id: 'inset-raised',
  caption: 'Before',
  tokens: (t) => ({ ...t, widgetRowLook: 'inset-raised' }),
  registry: earlierWidgetRows,
}
const rowsAfter: Variant = {
  ...current,
  id: 'raised-editors',
  caption: 'After',
}
const summariesBefore: Variant = {
  id: 'earlier-summaries',
  caption: 'Before',
  tokens: (t) => t,
  registry: earlierRowSummaries,
}

function pageVariants(page: CanvasGalleryPage): readonly Variant[] {
  switch (page) {
    case 'idle-outline':
      return [
        {
          id: 'previous',
          caption: 'Before',
          tokens: (t) => ({
            ...t,
            colors: { ...t.colors, nodeIdleOutline: t.colors.nodeOutline },
          }),
        },
        { ...current, id: 'quieter', caption: 'After' },
      ]
    case 'titles':
    case 'titles-content':
      return [
        {
          id: 'squeeze',
          caption: 'Before',
          tokens: (t) => ({ ...t, titleOverflow: 'squeeze' }),
        },
        {
          id: 'ellipsis',
          caption: 'After',
          tokens: (t) => ({ ...t, titleOverflow: 'ellipsis' }),
        },
      ]
    case 'types':
      return [
        {
          id: 'previous',
          caption: 'Before',
          tokens: (t) => ({ ...t, ...previousCanvasTypePaint }),
        },
        { ...current, caption: 'After' },
      ]
    case 'boundary-names':
      return [
        {
          ...current,
          id: 'current',
          caption: 'Before',
          boundaryNames: 'current',
        },
        { ...current, id: 'ids', caption: 'After', boundaryNames: 'ids' },
      ]
    case 'widgets':
    case 'core-rows':
    case 'collection-rows':
    case 'editor-rows':
    case 'widget-driven':
    case 'widget-offered':
    case 'widget-companions':
    case 'widget-states':
      return [rowsBefore, rowsAfter]
    case 'row-summaries':
      return [summariesBefore, { ...current, id: 'summaries', caption: 'After' }]
    default:
      return [current]
  }
}

/** Room around an example for pin dots, outlines and anything drawn past its nodes. */
const PAD = 10

interface Prepared {
  readonly variant: Variant
  readonly registry: WidgetRegistry
  readonly tokens: DesignTokens
  readonly fixture: CanvasGalleryFixture
}

function ExampleCard(props: {
  page: CanvasGalleryPage
  theme: Theme
  prepared: Prepared
  example: CanvasGalleryFixture['examples'][number]
  index: number
  onBadge: (hit: BadgeHit | undefined) => void
  tooltips: TooltipController
}) {
  let canvas!: HTMLCanvasElement
  const id = () =>
    `${props.page}-${props.index}${props.prepared.variant.id === 'current' ? '' : `-${props.prepared.variant.id}`}`
  createEffect(() => {
    const { page, theme, example } = props
    const { tokens, fixture, variant } = props.prepared
    const nodes = example.nodes?.map((index) => fixture.scene.nodes[index]!)
    const names = nodes && new Set(nodes.map((node) => node.id))
    const scene = example.scene
      ? example.scene
      : nodes && names
        ? {
            ...fixture.scene,
            nodes,
            links: fixture.scene.links.filter(
              (link) =>
                (link.from.kind === 'port' || link.from.kind === 'widgetTap') &&
                link.to.kind === 'port' &&
                names.has(link.from.node) &&
                names.has(link.to.node),
            ),
          }
        : fixture.scene
    const scale = fixture.scale
    const renderer = new CanvasRenderer(
      canvas,
      tokens,
      createRegistryPainter(props.prepared.registry),
    )
    renderer.setReducedMotion(true)
    renderer.setGridVisible(false)
    renderer.setScene(scene)
    renderer.setNodeStates(example.states ?? fixture.states)
    renderer.setBadges(example.badges ?? fixture.badges)
    renderer.setOverlay(example.overlay ?? fixture.overlay)
    renderer.setRowMarks(example.rowMarks ?? fixture.rowMarks)
    renderer.setCompanions(example.companions ?? fixture.companions)
    renderer.setInactiveNodes(example.inactive)
    renderer.setPresence(example.presence ?? [])
    renderer.setToolbox(example.toolbox ?? fixture.toolbox)
    const image = document.createElement('canvas')
    image.width = 320
    image.height = 160
    const imageContext = image.getContext('2d')!
    imageContext.fillStyle = tokens.colors.nodeHeader
    imageContext.fillRect(0, 0, 320, 160)
    imageContext.fillStyle = tokens.colors.selection
    imageContext.beginPath()
    imageContext.arc(210, 65, 42, 0, Math.PI * 2)
    imageContext.fill()
    renderer.setNodePreviews(
      page === 'previews'
        ? {
            ...fixture.previews,
            Image: { image, width: 320, height: 160 },
            Folded: { image, width: 320, height: 160 },
            Cached: { image, width: 320, height: 160, state: 'cached' },
            'Before running': { image, width: 320, height: 160, state: 'estimate' },
            'Minimized image': { image, width: 320, height: 160 },
            'Minimized opened': { image, width: 320, height: 160 },
          }
        : fixture.previews,
    )
    renderer.setNodeOutputTexts(fixture.outputTexts)
    renderer.setViewport({ x: 0, y: 0, scale })
    const measure = canvas.getContext('2d')!
    measure.font = `${tokens.fontSize}px ${tokens.fontFamily}`
    const labels = names ? [] : fixture.labels
    const box =
      page === 'minimap'
        ? { minX: 0, minY: 0, maxX: fixture.width, maxY: fixture.height }
        : sceneVisualBounds(
            // The painted scene: preview regions grow nodes.
            { ...renderer.getScene(), links: [] },
            fixture.previews,
            (node) => renderer.getNodeBadgeBounds(node),
          )!
    const include = (x: number, y: number) => {
      box.minX = Math.min(box.minX, x)
      box.minY = Math.min(box.minY, y)
      box.maxX = Math.max(box.maxX, x)
      box.maxY = Math.max(box.maxY, y)
    }
    // Points along each link's curve: its control hull reaches far past a
    // reverse link's drawn bend. The minimap draws none of these.
    for (const link of page === 'minimap' ? [] : scene.links) {
      const dx = linkControlOffset(link.x1, link.x2)
      for (let step = 0; step <= 32; step++) {
        const t = step / 32
        const a = (1 - t) ** 3
        const b = 3 * (1 - t) ** 2 * t
        const c = 3 * (1 - t) * t ** 2
        const d = t ** 3
        include(
          a * link.x1 + b * (link.x1 + dx) + c * (link.x2 - dx) + d * link.x2,
          (a + b) * link.y1 + (c + d) * link.y2,
        )
      }
    }
    const toolbox = page === 'minimap' ? undefined : renderer.getToolboxLayout()
    if (toolbox) {
      include(toolbox.x, toolbox.y)
      include(toolbox.x + toolbox.width, toolbox.y + toolbox.height)
    }
    const lineList = renderer.getLineListLayout()
    if (lineList) {
      include(lineList.x, lineList.y)
      include(lineList.x + lineList.width, lineList.y + lineList.height)
    }
    for (const label of labels) {
      include(label.x, label.y - tokens.fontSize)
      include(
        label.x + measure.measureText(label.text).width,
        label.y + tokens.fontSize,
      )
    }
    const pad = page === 'minimap' ? 0 : PAD
    const origin = { x: box.minX - pad, y: box.minY - pad }
    const width = Math.ceil((box.maxX - box.minX + pad * 2) * scale)
    const height = Math.ceil((box.maxY - box.minY + pad * 2) * scale)
    canvas.style.width = `${width}px`
    canvas.style.height = `${height}px`
    renderer.setViewport({ x: -origin.x * scale, y: -origin.y * scale, scale })
    renderer.renderNow()
    const paintLabels = () => {
      const context = canvas.getContext('2d')!
      context.save()
      context.setTransform(
        window.devicePixelRatio * scale,
        0,
        0,
        window.devicePixelRatio * scale,
        -origin.x * scale * window.devicePixelRatio,
        -origin.y * scale * window.devicePixelRatio,
      )
      context.font = `${tokens.fontSize}px ${tokens.fontFamily}`
      context.fillStyle = tokens.colors.label
      context.textBaseline = 'middle'
      for (const label of labels) context.fillText(label.text, label.x, label.y)
      context.restore()
    }
    paintLabels()
    let removeListeners: (() => void) | undefined
    if (Object.keys(fixture.badges).length > 0) {
      const hit = (event: PointerEvent | MouseEvent, includePresentation = false) => {
        const rect = canvas.getBoundingClientRect()
        return hitTestBadge(
          renderer.getScene(),
          fixture.badges,
          (event.clientX - rect.left) / scale + origin.x,
          (event.clientY - rect.top) / scale + origin.y,
          (node) => renderer.getNodeBadgeLayout(node),
          includePresentation,
        )
      }
      let hovered: string | undefined
      const hover = (event: PointerEvent) => {
        const target = event.type === 'pointerleave' ? undefined : hit(event, true)
        renderer.setOverlay({
          ...fixture.overlay,
          ...(target && target.badge.interactive !== false ? { hoveredBadge: { nodeId: target.node.id, badgeId: target.badge.id } } : {}),
        })
        renderer.renderNow()
        const key = target && `${target.node.id}:${target.badge.id}`
        if (key !== hovered) {
          hovered = key
          props.tooltips.hideMatching(() => true, canvas)
          const entry = target && renderer.getNodeBadgeLayout(target.node).find((entry) => entry.badge.id === target.badge.id)
          if (target && entry && (entry.overflow || renderer.getBadgeText(entry) !== target.badge.glyph)) {
            const label = (target.overflow ?? [target.badge]).map((badge) => badge.glyph).join(', ')
            props.tooltips.show(label, {
              x: event.clientX,
              y: event.clientY,
              paintedRect: () => {
                const rect = canvas.getBoundingClientRect()
                const badge = renderer.getNodeBadgeLayout(target.node).find((entry) => entry.badge.id === target.badge.id) ?? target.rect
                return new DOMRect(rect.left + (badge.x - origin.x) * scale,
                  rect.top + (badge.y - origin.y) * scale,
                  badge.width * scale, badge.height * scale)
              },
            }, false, false, canvas)
          }
        }
      }
      const activate = (event: MouseEvent) => props.onBadge(hit(event))
      canvas.addEventListener('pointermove', hover)
      canvas.addEventListener('pointerleave', hover)
      canvas.addEventListener('click', activate)
      removeListeners = () => {
        canvas.removeEventListener('pointermove', hover)
        canvas.removeEventListener('pointerleave', hover)
        canvas.removeEventListener('click', activate)
      }
    }
    if (page === 'minimap') {
      renderer.dispose()
      const context = canvas.getContext('2d')!
      context.resetTransform()
      context.scale(window.devicePixelRatio, window.devicePixelRatio)
      drawMinimap(context, {
        width: fixture.width,
        height: fixture.height,
        tokens,
        nodes: fixture.scene.nodes.map((node) => ({
          x: node.x,
          y: node.y,
          width: node.layout.width,
          height: node.layout.height,
          ...(fixture.states[node.id]
            ? { state: fixture.states[node.id]!.state }
            : {}),
          bypassed: node.node.mode === 'bypassed',
          ...(node.color ? { color: node.color } : {}),
        })),
        groups: fixture.scene.groups,
        links: fixture.scene.links.map((link) => ({
          from: { x: link.x1, y: link.y1 },
          to: { x: link.x2, y: link.y2 },
          ...(link.typeName !== undefined ? { typeName: link.typeName } : {}),
        })),
        reroutes: fixture.scene.reroutes,
        viewport: {
          x: 0,
          y: 0,
          scale: 1,
          canvasWidth: 600,
          canvasHeight: 350,
        },
      })
    }
    canvas.dataset.ready = `${page}-${theme}`
    canvas.dataset.variant = variant.id
    onCleanup(() => {
      removeListeners?.()
      props.tooltips.hideMatching(() => true, canvas)
      renderer.dispose()
      delete canvas.dataset.ready
    })
  })
  // A comparison names its example above the cards, so a card names its look.
  const caption = () => props.prepared.variant.caption || props.example.caption
  return (
    <figure class="dinkster-canvas-example">
      <div class="dinkster-canvas-example-stage">
        <canvas
          ref={canvas}
          role="img"
          aria-label={`${[props.example.caption, props.prepared.variant.caption].filter(Boolean).join(', ') || props.page} in ${props.theme} theme`}
          data-testid={`canvas-${id()}`}
        />
      </div>
      <Show when={caption()}>
        <figcaption class="dinkster-metadata">{caption()}</figcaption>
      </Show>
    </figure>
  )
}

// Every face the canvas paints with, loaded as the editor does before its
// first paint.
const canvasFontsLoaded = () => {
  const { fontSize, titleFontSize, fontFamily, fontMono } = defaultTokens
  const semibold = canvasPaintTokens.type.semiboldWeight
  return Promise.all([
    document.fonts.load(`${fontSize}px ${fontFamily}`),
    document.fonts.load(`${fontSize}px ${fontMono}`),
    document.fonts.load(`${semibold} ${titleFontSize}px ${fontFamily}`),
    document.fonts.load(`italic ${semibold} ${titleFontSize}px ${fontFamily}`),
  ])
}

export function CanvasGallery() {
  const tooltips = new TooltipController()
  const [tooltip, setTooltip] = createSignal(tooltips.visible)
  tooltips.register({ id: 'gallery.badge', resolve: (target) =>
    typeof target === 'string' ? { lines: [target] } : undefined })
  const unsubscribe = tooltips.subscribe(() => setTooltip(tooltips.visible))
  onCleanup(() => { unsubscribe(); tooltips.hide() })
  onMount(() => {
    const key = (event: KeyboardEvent) => { if (event.key === 'Escape') tooltips.hide() }
    const dismiss = () => tooltips.hide()
    document.addEventListener('keydown', key)
    document.addEventListener('pointerdown', dismiss)
    window.addEventListener('blur', dismiss)
    window.addEventListener('resize', dismiss)
    window.addEventListener('scroll', dismiss, true)
    onCleanup(() => {
      document.removeEventListener('keydown', key)
      document.removeEventListener('pointerdown', dismiss)
      window.removeEventListener('blur', dismiss)
      window.removeEventListener('resize', dismiss)
      window.removeEventListener('scroll', dismiss, true)
    })
  })
  // Only the dark theme is designed; `?theme=light` keeps the light theme
  // reachable for checks without a control on the page.
  const theme = (): Theme =>
    new URLSearchParams(window.location.search).get('theme') === 'light'
      ? 'light'
      : 'dark'
  const page = canvasPage
  writePageToAddress(page())
  const step = (by: number) => pageOrder[pageOrder.indexOf(page()) + by]
  // A page opened by its own link paints before any other page has loaded
  // the canvas faces, so every canvas here waits for all of them.
  const [fontsReady, setFontsReady] = createSignal(false)
  void canvasFontsLoaded().then(() => setFontsReady(true))
  const [widgetId, setWidgetId] = createSignal('float')
  const [prepared, setPrepared] = createSignal<readonly Prepared[]>([])
  const [badgeDetails, setBadgeDetails] = createSignal<BadgeHit>()
  registerCatalog('en', english)
  const registry = createWidgetRegistry()
  registerCoreWidgets(widgetRegistrationDoors(registry))
  const readoutLines = (spec: WidgetSpec, value: Json) => {
    const kind = registry.kind(spec.widgetType)
    const view = registry
      .viewsFor(spec.widgetType)
      .find((candidate) => candidate.id === kind?.defaultView(spec))
    return view?.readout?.(value, spec) ?? []
  }
  createEffect(() => {
    const currentTheme = theme()
    const currentPage = page()
    const currentWidget = widgetId()
    document.documentElement.dataset.theme = currentTheme
    setPrepared([])
    if (currentPage === 'subgraph-frames') return
    if (currentPage === 'exposure-rows') return
    if (currentPage === 'row-editing' || currentPage === 'row-states' || currentPage === 'row-lists' || currentPage === 'lookups' || currentPage === 'row-automatic' || currentPage === 'color-editing' || currentPage === 'in-node-editors' || currentPage === 'editor-choice-placement' || currentPage === 'node-look' || currentPage === 'problem-box' || currentPage === 'fixes-notice' || currentPage === 'save-target-box' || currentPage === 'row-file-previews') return
    let disposed = false
    void canvasFontsLoaded().then(() => {
      if (disposed) return
      const colors = canvasColorsForTheme(currentTheme)
      const base: DesignTokens = {
        ...defaultTokens,
        stateColors: {
          ...defaultTokens.stateColors,
          pending: colors.pendingOutline,
          skipped: colors.skippedOutline,
        },
        ...canvasTypePaintForTheme(currentTheme),
        colors,
      }
      const measureContext = document.createElement('canvas').getContext('2d')!
      const widgetMeasure: WidgetMeasure = (spec) => {
        const kind = registry.kind(spec.widgetType)
        const view = registry
          .viewsFor(spec.widgetType)
          .find((view) => view.id === kind?.defaultView(spec))
        return view
          ? { viewId: view.id, rows: view.measure(spec).rows }
          : undefined
      }
      setPrepared(
        pageVariants(currentPage).map((variant) => {
          const tokens = variant.tokens(base, currentTheme)
          const measure: TextMeasurer = (text, role) => {
            const title = role === 'title' || role === 'renamedTitle'
            measureContext.font = `${title ? `${canvasPaintTokens.type.semiboldWeight} ` : ''}${title ? tokens.titleFontSize : tokens.fontSize}px ${tokens.fontFamily}`
            return measureContext.measureText(text).width
          }
          return {
            variant,
            registry: variant.registry?.(registry) ?? registry,
            tokens,
            fixture: createCanvasGalleryFixture(
              currentPage,
              tokens,
              measure,
              widgetMeasure,
              galleryWidgetInputs.find((input) => input.id === currentWidget)!,
              variant.boundaryNames,
            ),
          }
        }),
      )
    })
    onCleanup(() => {
      disposed = true
    })
  })
  onCleanup(() => {
    document.documentElement.dataset.theme = 'dark'
    const url = new URL(window.location.href)
    url.searchParams.delete('page')
    window.history.replaceState(window.history.state, '', url)
  })
  const card = (
    example: CanvasGalleryFixture['examples'][number],
    index: number,
    variant: Prepared,
  ) => (
    <ExampleCard
      page={page()}
      theme={theme()}
      prepared={variant}
      example={example}
      index={index}
      onBadge={setBadgeDetails}
      tooltips={tooltips}
    />
  )
  return (
    <>
      <Show when={tooltip()}>{(tip) => <ProductTooltip tip={tip()} label="Context help" />}</Show>
      <Show when={page() === 'widget-states'}>
        <div class="dinkster-actions">
          <ProductField label="Widget kind">
            {(attributes) => (
              <ProductSelect
                {...attributes}
                value={widgetId()}
                onChange={setWidgetId}
                options={galleryWidgetInputs.map((input) => ({ value: input.id, label: input.id }))}
              />
            )}
          </ProductField>
        </div>
      </Show>
      <ProductSection title={pageLabel(page())} description={pageNotes[page()]}>
        <Show when={fontsReady() && page() === 'node-look'}>
          <NodeLookGallery theme={theme()} />
        </Show>
        <Show when={fontsReady() && page() === 'row-editing'}>
          <RowEditingGallery theme={theme()} />
        </Show>
        <Show when={fontsReady() && page() === 'row-states'}>
          <RowStatesGallery theme={theme()} />
        </Show>
        <Show when={fontsReady() && page() === 'exposure-rows'}>
          <ExposureRowsGallery theme={theme()} />
        </Show>
        <Show when={fontsReady() && page() === 'row-lists'}>
          <RowListsGallery theme={theme()} />
        </Show>
        <Show when={fontsReady() && page() === 'lookups'}>
          <LookupsGallery theme={theme()} />
        </Show>
        <Show when={fontsReady() && page() === 'color-editing'}>
          <ColorEditingGallery theme={theme()} />
        </Show>
        <Show when={page() === 'boundary-tree'}>
          <BoundaryTreeGallery />
        </Show>
        <Show when={fontsReady() && page() === 'subgraph-frames'}>
          <SubgraphFramesGallery registry={registry} theme={theme()} />
        </Show>
        <Show when={fontsReady() && page() === 'save-target-box'}>
          <SaveTargetBoxGallery theme={theme()} />
        </Show>
        <Show when={fontsReady() && page() === 'row-automatic'}>
          <RowAutomaticGallery theme={theme()} />
        </Show>
        <Show when={fontsReady() && page() === 'in-node-editors'}>
          <InNodeEditorsGallery theme={theme()} />
        </Show>
        <Show when={fontsReady() && page() === 'editor-choice-placement'}>
          <EditorChoicePlacementGallery />
        </Show>
        <Show when={fontsReady() && page() === 'problem-box'}>
          <ProblemBoxGallery theme={theme()} />
        </Show>
        <Show when={fontsReady() && page() === 'fixes-notice'}>
          <FixesNoticeGallery theme={theme()} />
        </Show>
        <Show when={fontsReady() && page() === 'row-file-previews'}>
          <RowFilePreviewsGallery theme={theme()} registry={registry} />
        </Show>
        <Show when={prepared()[0]}>
          {(first) => (
            <Show
              when={prepared().length > 1}
              fallback={
                <div class="dinkster-canvas-examples">
                  <For each={first().fixture.examples}>
                    {(example, index) => card(example, index(), first())}
                  </For>
                </div>
              }
            >
              <For each={first().fixture.examples}>
                {(example, index) => (
                  <div class="dinkster-canvas-comparison">
                    <Show when={example.caption}>
                      <h3>{example.caption}</h3>
                    </Show>
                    <div class="dinkster-canvas-examples">
                      <For each={prepared()}>
                        {(variant) => card(example, index(), variant)}
                      </For>
                    </div>
                  </div>
                )}
              </For>
            </Show>
          )}
        </Show>
      </ProductSection>
      <Show when={page() === 'core-rows'}>
        <ProductSection
          title="Canvas text input"
          description="The shared text field at canvas density, not a number-editing proposal. Values remain exact strings; no parsing or editor behavior is added."
        >
          <ProductPanel>
            <ProductField label="Default field">
              {(attributes) => <ProductTextInput {...attributes} value="42" />}
            </ProductField>
            <ProductField label="Canvas seed">
              {(attributes) => (
                <ProductTextInput
                  {...attributes}
                  density="canvas"
                  inputMode="numeric"
                  value="18446744073709551615"
                />
              )}
            </ProductField>
            <ProductField label="Canvas decimal">
              {(attributes) => (
                <ProductTextInput
                  {...attributes}
                  density="canvas"
                  inputMode="decimal"
                  value="-0.125"
                />
              )}
            </ProductField>
            <ProductField label="Unavailable canvas field">
              {(attributes) => (
                <ProductTextInput
                  {...attributes}
                  density="canvas"
                  disabled
                  value="24"
                />
              )}
            </ProductField>
            <ProductField label="Read-only canvas field">
              {(attributes) => (
                <ProductTextInput
                  {...attributes}
                  density="canvas"
                  readOnly
                  value="9007199254740993"
                />
              )}
            </ProductField>
            <ProductField
              label="Invalid canvas field"
              error="Enter a numeric value."
            >
              {(attributes) => (
                <ProductTextInput
                  {...attributes}
                  density="canvas"
                  value="not a number"
                />
              )}
            </ProductField>
          </ProductPanel>
        </ProductSection>
      </Show>
      <Show when={page() === 'row-summaries'}>
        <ProductSection
          title="Readout on pointing"
          description="Pointing at a row shows its whole value in the canvas tooltip, without opening the editor and without changing anything: the summary, then each item with its position, at most 20 before a count of the rest."
        >
          <div class="dinkster-canvas-examples">
            <For each={rowSummaryReadouts}>
              {(readout) => (
                <ProductPanel>
                  <p class="dinkster-metadata">{readout.label}</p>
                  <For each={readoutLines(readout.spec, readout.value)}>
                    {(line) => <p class="dinkster-description">{line}</p>}
                  </For>
                </ProductPanel>
              )}
            </For>
          </div>
        </ProductSection>
        <ProductSection
          title="Values beside the open row"
          description="A value the side part names, such as the field's default, reads as the closed row would read it, in full, and never as JSON."
        >
          <div class="dinkster-canvas-comparison">
            <h3>The crop row has the keyboard; its side part names the default.</h3>
            <div class="dinkster-canvas-examples">
              <For each={[['Before', true], ['After', false]] as const}>
                {([caption, jsonDefault]) => (
                  <RowEditingExample
                    example={{
                      id: 'crop-default',
                      caption,
                      scale: 1,
                      width: MARGIN + NODE_WIDTH + SIDE_ROOM,
                      node: { x: MARGIN, y: MARGIN },
                      focus: 'crop',
                      schema: rowSummaryFocusSchema,
                    }}
                    theme={theme()}
                    registry={jsonDefault ? earlierRowSummaries(registry) : registry}
                    jsonDefault={jsonDefault}
                    testIdPrefix={`row-summaries-focus-${caption.toLowerCase()}`}
                  />
                )}
              </For>
            </div>
          </div>
        </ProductSection>
      </Show>
      <Show when={badgeDetails()}>
        {(details) => (
          <ProductDialog
            title="Node details"
            onDismiss={() => setBadgeDetails(undefined)}
          >
            <For each={details().overflow ?? [details().badge]}>
              {(badge) => <p class="dinkster-description">{badge.glyph}</p>}
            </For>
            <footer class="dinkster-dialog-actions">
              <ProductButton onClick={() => setBadgeDetails(undefined)}>
                Close
              </ProductButton>
            </footer>
          </ProductDialog>
        )}
      </Show>
      <nav class="dinkster-canvas-steps" aria-label="Canvas pages">
        <For each={[-1, 1] as const}>
          {(by) => (
            <Show when={step(by)} fallback={<span />}>
              {(target) => (
                <ProductLink
                  href={canvasPageHref(target())}
                  rel={by < 0 ? 'prev' : 'next'}
                  data-step={by < 0 ? 'previous' : 'next'}
                  onClick={(event) => {
                    if (
                      event.button !== 0 ||
                      event.ctrlKey ||
                      event.metaKey ||
                      event.altKey ||
                      event.shiftKey
                    )
                      return
                    event.preventDefault()
                    selectCanvasPage(canvasPageHref(target()))
                    window.scrollTo(0, 0)
                  }}
                >
                  <span class="dinkster-metadata">
                    {by < 0 ? 'Previous page' : 'Next page'}
                  </span>
                  <span>{pageLabel(target())}</span>
                </ProductLink>
              )}
            </Show>
          )}
        </For>
      </nav>
    </>
  )
}
