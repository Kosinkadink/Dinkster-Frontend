import {
  For,
  Index,
  Show,
  children,
  createEffect,
  createSignal,
  createUniqueId,
  onCleanup,
  onMount,
  splitProps,
  untrack,
  type JSX,
} from 'solid-js'
import { Dynamic, Portal } from 'solid-js/web'
import { canvasPaintTokens, measureWidth, SUBGRAPH_ICON } from '@dinkster/canvas'
import { Icon as LucideBaseIcon, type IconNode } from 'lucide-solid'
import ArrowDown from 'lucide-solid/icons/arrow-down'
import ArrowUp from 'lucide-solid/icons/arrow-up'
import ChevronDown from 'lucide-solid/icons/chevron-down'
import CircleAlert from 'lucide-solid/icons/circle-alert'
import Dice5 from 'lucide-solid/icons/dice-5'
import Lock from 'lucide-solid/icons/lock'
import Minus from 'lucide-solid/icons/minus'
import Plus from 'lucide-solid/icons/plus'
import { CanvasRowList, canvasListBox, canvasListLayout } from './canvas-list.js'
import { ProductButton, ProductTextArea } from './controls.js'
import { formatProductString, useProductStrings } from './strings.js'
import { ProductScrollbar } from './scroll.js'

/** A box in screen pixels. */
export interface CanvasBox {
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
}

/**
 * Facts join the field on the right, then left, then sit above their own field.
 * A field too close to the window's top uses the space below instead.
 */
export type CanvasSidePlace =
  | 'right'
  | 'left'
  | 'below-node'
  | 'below-field'
  | 'above-node'
  | 'above-field'

/** Where the side part goes and how it fits the visible canvas. */
export interface CanvasSideLayout {
  readonly place: CanvasSidePlace
  /** Facts stay measured but are unavailable when an open panel leaves no room. */
  readonly sideHidden?: boolean
  /** The side part's top, from the field's top, at normal size. */
  readonly sideTop: number
  /** The height the side part may take before it scrolls, at normal size. */
  readonly sideMaxHeight?: number
  /** Detached side parts slide horizontally to stay on the canvas. */
  readonly sideLeft?: number | undefined
  /** The visible canvas width, at normal size. */
  readonly sideMaxWidth?: number
}

/** A side part's size at normal size. */
export interface CanvasSideSize {
  readonly width: number
  readonly height: number
}

/**
 * Facts join the field's right end, then its left, level with its top.
 * With neither side free they sit above their field, or below when the top has no room.
 * Detached boxes slide sideways to fit without moving any node or row.
 * Boxes and node edges are screen pixels; the returned offsets are local
 * to the field. A caller without a node uses the field's edges.
 */
export function canvasSideLayout(
  row: CanvasBox,
  bounds: CanvasBox,
  side: CanvasSideSize,
  scale: number,
  node: { readonly left: number; readonly right: number } = { left: row.x, right: row.x + row.width },
): CanvasSideLayout {
  const zoom = Math.max(1, scale)
  if (row.y + side.height * zoom <= bounds.y + bounds.height) {
    const place = row.x + row.width + side.width * zoom <= bounds.x + bounds.width ? 'right'
      : row.x - side.width * zoom >= bounds.x ? 'left' : undefined
    if (place !== undefined)
      return { place, sideTop: 0, sideMaxHeight: (bounds.y + bounds.height - row.y) / zoom }
  }
  const gap = canvasPaintTokens.node.editorSpace.pad
  const right = Math.max(node.right, row.x + row.width) + gap
  const left = Math.min(node.left, row.x) - gap - side.width * zoom
  const place = right + side.width * zoom <= bounds.x + bounds.width ? 'right'
    : left >= bounds.x ? 'left'
      : row.y - gap - side.height * zoom >= bounds.y ? 'above-field' : 'below-field'
  const height = Math.min(side.height * zoom, bounds.height)
  const beside = place === 'right' || place === 'left'
  const top = beside ? Math.max(bounds.y, Math.min(row.y, bounds.y + bounds.height - height))
    : place === 'above-field' ? row.y - gap - side.height * zoom : row.y + row.height + gap
  const x = place === 'right' ? right : place === 'left' ? left
    : Math.max(bounds.x, Math.min(row.x, bounds.x + bounds.width - side.width * zoom))
  return {
    place,
    sideLeft: (x - row.x) / zoom,
    sideTop: (top - row.y) / zoom,
    sideMaxHeight: Math.max(0, bounds.y + bounds.height - top) / zoom,
  }
}

/**
 * The outline around an open field and its side part, as one path: an L
 * (or a T, when the side part slid) when the side part sits beside the
 * row, one box when it sits under or over the field. Coordinates are local
 * to the field, whose top left is 0,0; `sideTop` is the side part's top.
 */
export function canvasFieldOutline(
  field: { readonly width: number; readonly height: number },
  side: { readonly width: number; readonly height: number } | undefined,
  place: CanvasSidePlace,
  sideTop: number,
  radius: number,
  inset: number,
): string {
  const w = field.width
  const h = field.height
  let points: [number, number][]
  if (side === undefined || place === 'below-node' || place === 'above-node')
    points = [
      [0, 0],
      [w, 0],
      [w, h],
      [0, h],
    ]
  else if (place === 'below-field')
    points = [
      [0, 0],
      [w, 0],
      [w, h + side.height],
      [0, h + side.height],
    ]
  else if (place === 'above-field')
    points = [
      [0, -side.height],
      [w, -side.height],
      [w, h],
      [0, h],
    ]
  else if (place === 'right') {
    const sideBottom = sideTop + side.height
    points = [
      [0, 0],
      [w, 0],
      [w, sideTop],
      [w + side.width, sideTop],
      [w + side.width, sideBottom],
      [w, sideBottom],
      [w, h],
      [0, h],
    ]
  } else {
    const sideBottom = sideTop + side.height
    points = [
      [-side.width, sideTop],
      [0, sideTop],
      [0, 0],
      [w, 0],
      [w, h],
      [0, h],
      [0, sideBottom],
      [-side.width, sideBottom],
    ]
  }
  // A side part no taller than the field leaves repeated and straight-through
  // points; drop them so every remaining point is a real corner.
  const distinct = points.filter(
    (point, index) =>
      point[0] !== points[(index + points.length - 1) % points.length]![0] ||
      point[1] !== points[(index + points.length - 1) % points.length]![1],
  )
  const cleaned = distinct.filter((point, index) => {
    const before = distinct[(index + distinct.length - 1) % distinct.length]!
    const after = distinct[(index + 1) % distinct.length]!
    return (
      (point[0] - before[0]) * (after[1] - point[1]) !==
      (point[1] - before[1]) * (after[0] - point[0])
    )
  })
  // Keep the stroke inside the shape on every edge, the inside corner of an
  // L included: move each edge inward along its normal. The points run
  // clockwise on screen, so the inside is to the right of each edge.
  const normal = (from: [number, number], to: [number, number]) => [
    -Math.sign(to[1] - from[1]),
    Math.sign(to[0] - from[0]),
  ]
  const inside = cleaned.map(([x, y], index): [number, number] => {
    const before = normal(
      cleaned[(index + cleaned.length - 1) % cleaned.length]!,
      [x, y],
    )
    const after = normal([x, y], cleaned[(index + 1) % cleaned.length]!)
    return [
      x + inset * (before[0]! + after[0]!),
      y + inset * (before[1]! + after[1]!),
    ]
  })
  // Round only the outer corners; the inside corner of an L stays square.
  const convex = (index: number) => {
    const [ax, ay] = inside[(index + inside.length - 1) % inside.length]!
    const [bx, by] = inside[index]!
    const [cx, cy] = inside[(index + 1) % inside.length]!
    return (bx - ax) * (cy - by) - (by - ay) * (cx - bx) > 0
  }
  const segments = inside.map(([x, y], index) => {
    const [px, py] = inside[(index + inside.length - 1) % inside.length]!
    const [nx, ny] = inside[(index + 1) % inside.length]!
    if (!convex(index)) return `L ${x} ${y}`
    const toward = (tx: number, ty: number) => {
      const length = Math.hypot(tx - x, ty - y) || 1
      const r = Math.min(radius, length / 2)
      return [x + ((tx - x) / length) * r, y + ((ty - y) / length) * r]
    }
    const [sx, sy] = toward(px, py)
    const [ex, ey] = toward(nx, ny)
    return `L ${sx} ${sy} Q ${x} ${y} ${ex} ${ey}`
  })
  return `M${segments.join(' ').slice(1)} Z`
}

export interface CanvasSideFact {
  readonly key: JSX.Element
  readonly value: JSX.Element
  readonly alternatives?: readonly string[]
  /** Names and text have no fixed widest reading; above a field they use a whole line. */
  readonly unbounded?: boolean
  /** Keep the fact's space while nothing is being inspected. */
  readonly hidden?: boolean
  /** A lookup's answer belongs with the changing messages, not the controls. */
  readonly transient?: boolean
}

/** Where an open field's panel, such as a color picker, hangs: under the field or over it. */
export type CanvasPanelPlace = 'below' | 'above'

/** Places the field and its opened controls as one protected block. */
export function canvasPanelLayout(
  row: CanvasBox,
  bounds: CanvasBox,
  panelHeight: number,
  side: CanvasSideSize,
  scale: number,
  node?: { readonly left: number; readonly right: number },
  opening?: CanvasSideLayout & { readonly rowTop: number; readonly panelPlace: CanvasPanelPlace },
): CanvasSideLayout & { readonly rowTop: number; readonly panelPlace: CanvasPanelPlace; readonly panelMaxHeight?: number } {
  const zoom = Math.max(1, scale)
  const bottom = bounds.y + bounds.height
  const panel = Math.min(panelHeight * zoom, Math.max(0, bounds.height - row.height))
  const panelPlace = opening?.panelPlace ?? (row.y + row.height + panel <= bottom || row.y - panel < bounds.y ? 'below' : 'above')
  let rowTop = opening?.rowTop ?? Math.max(bounds.y + (panelPlace === 'above' ? panel : 0),
    Math.min(row.y, bottom - row.height - (panelPlace === 'below' ? panel : 0)))
  let column = { ...row, y: rowTop - (panelPlace === 'above' ? panel : 0), height: row.height + panel }
  const facts = canvasSideLayout(column, bounds, side, scale, node)
  const sideX = row.x + (opening?.sideLeft ?? (opening?.place === 'left' ? -side.width
    : opening?.place === 'right' ? row.width / zoom : 0)) * zoom
  // A refusal can add a side part after opening. Hold its place only while
  // its measured width still fits the visible canvas.
  const held = sideX < bounds.x || sideX + side.width * zoom > bounds.x + bounds.width ? undefined : opening
  const place = held?.place ?? facts.place
  const beside = place === 'right' || place === 'left'
  const joined = place === 'below-field'
  const gap = joined ? 0 : canvasPaintTokens.node.editorSpace.pad
  const hidden = held?.sideHidden ?? (side.width * zoom > bounds.width ||
    (beside ? side.height * zoom > bounds.height : column.height + gap + side.height * zoom > bounds.height))
  if (!held && joined && !hidden) {
    rowTop = Math.min(rowTop, bottom - row.height - (panelPlace === 'below' ? panel : 0) - side.height * zoom)
    column = { ...column, y: rowTop - (panelPlace === 'above' ? panel : 0) }
  }
  const top = beside ? Math.max(bounds.y, Math.min(rowTop, bottom - side.height * zoom))
    : joined ? column.y + column.height : column.y - gap - side.height * zoom
  return {
    place,
    rowTop,
    panelPlace,
    ...(panel < panelHeight * zoom ? { panelMaxHeight: panel / zoom } : {}),
    sideTop: held?.sideTop ?? (top - column.y) / zoom,
    sideLeft: joined ? undefined : held === undefined ? facts.sideLeft : held.sideLeft,
    sideHidden: hidden,
  }
}

export const CANVAS_ROW_FRAME_KEYS = [
  'rowWidth', 'rowScale', 'place',
  'sideTop', 'sideMaxHeight', 'sideLeft', 'sideMaxWidth', 'sideFullWidth',
  'sideHidden', 'side', 'onSideSize', 'ref', 'look', 'zoomed',
] as const satisfies readonly (keyof CanvasRowFrameProps)[]

interface CanvasRowFrameProps {
  /** Width of the row in screen pixels. */
  rowWidth: number
  /** Only the editable row magnifies; panels and side parts do not. */
  rowScale?: number
  /**
   * A screen-sized panel width, independent of a magnified or clipped row:
   * above normal zoom such a panel has its own outline. Without it the panel
   * takes the row's width and shares its outline at every zoom.
   */
  panelWidth?: number
  /** Height of a painted row whose focus frame has no content of its own. */
  rowHeight?: number
  /** List headings grow vertically instead of hiding their final words. */
  wrapLabel?: boolean
  place: CanvasSidePlace
  /**
   * The side part's top at normal size, from the row's top, or from the
   * panel's top when a panel hangs over the row: the row and its panel are
   * one column, and the side part sits beside, under or over that column.
   */
  sideTop?: number
  /** The height the side part may take before it scrolls. */
  sideMaxHeight?: number
  /** Horizontal offset for a detached side part, at normal size. */
  sideLeft?: number | undefined
  /** The visible canvas width, at normal size. */
  sideMaxWidth?: number
  /** Reserve the existing width limit when names or values can arrive later. */
  sideFullWidth?: boolean
  sideHidden?: boolean
  side?: JSX.Element
  /** The side part's own size, before any height limit. */
  onSideSize?: (size: CanvasSideSize) => void
  ref?: (element: HTMLDivElement) => void
  /** The flat-title node look moves the steppers inward, as the canvas does. */
  look?: 'original' | 'flat-title'
  /** The caller scales the field with the canvas, zoomed in. */
  zoomed?: boolean
  /** Content hung under or over the row at its width, inside the same outline. */
  panel?: JSX.Element
  panelPlace?: CanvasPanelPlace
  /** The height the panel may take before it scrolls, at normal size. */
  panelMaxHeight?: number
}

/**
 * What an open field and a row the keyboard is on share: the outline around
 * the row's box and its side part, and the side part's place.
 */
export function CanvasRowFrame(
  props: CanvasRowFrameProps & {
    focus?: boolean
    neutral?: boolean
    steppers?: boolean
    children?: JSX.Element
  },
) {
  // Made once: the row's content keeps its own bindings, and an input made
  // again on every change would lose its cursor.
  const content = untrack(() => props.children)
  // Resize observers must not construct controls outside their provider.
  const sideContent = children(() => props.side)
  const panelContent = children(() => props.panel)
  let root!: HTMLDivElement
  let row!: HTMLDivElement
  let side: HTMLDivElement | undefined
  let panel: HTMLDivElement | undefined
  let opening: CanvasSideSize | undefined
  let openingFrame: number | undefined
  const [rowHeight, setRowHeight] = createSignal(0)
  const [panelHeight, setPanelHeight] = createSignal(0)
  const separatePanel = () => (props.rowScale ?? 1) > 1 && panelContent() !== undefined && props.panelWidth !== undefined
  const [sideSize, setSideSize] = createSignal<{
    width: number
    height: number
    top: number
  }>()
  // The column's top from the row's top: a panel over the row raises it.
  const columnTop = () => (props.panelPlace === 'above' ? -panelHeight() : 0)
  let reported: CanvasSideSize | undefined
  const measure = () => {
    root.style.width = `${props.rowWidth}px`
    row.style.scale = String(props.rowScale ?? 1)
    row.style.width = `${props.rowWidth / (props.rowScale ?? 1)}px`
    row.style.height = props.rowHeight === undefined ? '' : `${props.rowHeight}px`
    setRowHeight(row.offsetHeight * (props.rowScale ?? 1))
    if (panel) {
      panel.style.width = `${(separatePanel() ? props.panelWidth : undefined) ?? props.rowWidth}px`
      panel.style.maxHeight =
        props.panelMaxHeight === undefined ? '' : `${props.panelMaxHeight}px`
      // Filtering must not shorten the shared outline above stationary facts.
      panel.style.minHeight = props.place === 'below-field' && props.sideLeft === undefined && props.sideTop !== undefined
        ? `${Math.max(0, props.sideTop - rowHeight())}px` : ''
      setPanelHeight(panel.offsetHeight)
    } else setPanelHeight(0)
    root.style.height = `${rowHeight() + (props.panelPlace === 'above' ? 0 : panelHeight())}px`
    if (panel) panel.style.top = props.panelPlace === 'above' ? '' : `${rowHeight()}px`
    if (!side || !sideContent()) {
      opening = undefined
      setSideSize(undefined)
      return
    }
    side.style.maxHeight =
      props.sideMaxHeight === undefined ? '' : `${props.sideMaxHeight}px`
    side.style.left = props.sideLeft === undefined ? '' : `${props.sideLeft}px`
    const detached = props.place === 'below-node' || props.place === 'above-node'
    side.style.maxWidth = props.sideMaxWidth === undefined || !detached
      ? '' : `min(calc(var(--dinkster-space-32) * 8), ${props.sideMaxWidth}px)`
    side.style.minWidth = props.sideMaxWidth === undefined || !detached
      ? '' : `min(calc(var(--dinkster-space-32) * 5), ${props.sideMaxWidth}px)`
    side.style.width = props.sideLeft === undefined && (props.place === 'above-field' || props.place === 'below-field')
      ? '' : opening !== undefined ? `${opening.width}px`
        : props.sideFullWidth ? 'calc(var(--dinkster-space-32) * 8)' : ''
    const size = { width: side.offsetWidth, height: side.offsetHeight }
    // Detached scalar facts already include their current height in sideTop.
    const above = (props.sideLeft === undefined || panelContent() !== undefined) &&
      (props.place === 'above-node' || props.place === 'above-field')
    const heightAtOpen = opening === undefined ? size.height : Math.min(opening.height, props.sideMaxHeight ?? Infinity)
    const sideTop = (props.sideTop ?? 0) - (above ? size.height - heightAtOpen : 0)
    side.style.top = `${sideTop + columnTop()}px`
    const previous = sideSize()
    if (previous?.width !== size.width || previous.height !== size.height || previous.top !== sideTop)
      setSideSize({ ...size, top: sideTop })
    // A side part beside a panel that reaches past the panel's bottom meets
    // it at an inside corner, which stays square.
    root.dataset.sidePast = String(
      sideTop + size.height > rowHeight() + panelHeight(),
    )
    // A side part held to a height reports the height its lines need, so
    // its place is chosen from its whole size.
    const whole = {
      width: size.width,
      height: side.scrollHeight + side.offsetHeight - side.clientHeight,
    }
    if (
      whole.width !== reported?.width ||
      whole.height !== reported.height
    ) {
      reported = whole
      props.onSideSize?.(whole)
    }
  }
  createEffect(() => {
    void [
      props.rowWidth,
      props.rowScale,
      props.rowHeight,
      props.place,
      props.sideTop,
      props.sideMaxHeight,
      props.sideLeft,
      props.sideMaxWidth,
      props.sideFullWidth,
      props.sideHidden,
      sideContent(),
      panelContent(),
      props.panelWidth,
      props.panelPlace,
      props.panelMaxHeight,
    ]
    measure()
  })
  onMount(() => {
    const observer = new ResizeObserver(measure)
    observer.observe(root)
    observer.observe(row)
    if (panel) observer.observe(panel)
    onCleanup(() => observer.disconnect())
  })
  onCleanup(() => { if (openingFrame !== undefined) cancelAnimationFrame(openingFrame) })
  const outline = () =>
    canvasFieldOutline(
      { width: props.rowWidth, height: rowHeight() + (separatePanel() ? 0 : panelHeight()) },
      props.sideHidden || separatePanel() || props.sideLeft !== undefined ? undefined : sideSize(),
      props.place,
      (props.sideTop ?? 0) + (separatePanel() ? columnTop() : 0),
      4,
      1,
    )
  return (
    <div
      ref={(element) => {
        root = element
        props.ref?.(element)
      }}
      class="dinkster-canvas-field"
      data-place={props.place}
      data-side={sideContent() !== undefined}
      data-detached={props.sideLeft !== undefined}
      data-side-hidden={props.sideHidden === true}
      data-side-joined={panelContent() !== undefined && props.place === 'below-field' && props.sideLeft === undefined}
      data-panel={panelContent() === undefined ? 'none' : (props.panelPlace ?? 'below')}
      data-look={props.look ?? 'original'}
      data-focus={props.focus === true}
      data-overlay={content === undefined}
      data-neutral={props.neutral === true}
      data-zoomed={props.zoomed === true}
      data-wrap-label={props.wrapLabel === true}
      data-testid={props.focus === true ? 'canvas-row-focus' : 'canvas-row-field'}
    >
      <div
        ref={(element) => (row = element)}
        class="dinkster-canvas-field-row"
        data-steppers={props.steppers === true}
      >
        {content}
      </div>
      <Show when={panelContent()}>
        <div
          ref={(element) => (panel = element)}
          class="dinkster-canvas-field-panel"
          data-place={props.panelPlace ?? 'below'}
        >
          {panelContent()}
        </div>
        <ProductScrollbar target={() => panel} />
      </Show>
      <Show when={sideContent()}>
        <div
          ref={(element) => {
            side = element
            opening = undefined
            const observer = new ResizeObserver(measure)
            observer.observe(element)
            onCleanup(() => observer.disconnect())
            if (openingFrame !== undefined) cancelAnimationFrame(openingFrame)
            // Measure alternatives in the bundled font before fixing the opening width.
            openingFrame = requestAnimationFrame(async () => {
              await document.fonts?.ready
              if (!element.isConnected) return
              opening = {
                // Keep fractional CSS pixels so locking the width cannot wrap another line.
                width: element.getBoundingClientRect().width,
                height: element.scrollHeight + element.offsetHeight - element.clientHeight,
              }
              measure()
            })
          }}
          class="dinkster-canvas-field-side"
          data-place={props.place}
          inert={props.sideHidden === true}
          aria-hidden={props.sideHidden === true}
        >
          {sideContent()}
        </div>
        <ProductScrollbar target={() => side} />
      </Show>
      <svg class="dinkster-canvas-field-outline" aria-hidden="true">
        <path
          class="dinkster-canvas-field-outline-path"
          d={outline()}
          transform={`translate(0 ${separatePanel() ? 0 : columnTop()})`}
        />
        <Show when={separatePanel()}>
          <path class="dinkster-canvas-field-outline-path" d={canvasFieldOutline({ width: props.panelWidth!, height: panelHeight() }, undefined, 'right', 0, 4, 1)}
            transform={`translate(0 ${props.panelPlace === 'above' ? -panelHeight() : rowHeight()})`} />
        </Show>
        <Show when={!props.sideHidden && (props.sideLeft !== undefined || separatePanel()) && sideSize()}>{(size) => <path class="dinkster-canvas-field-outline-path" d={canvasFieldOutline(size(), undefined, 'right', 0, 4, 1)}
          transform={`translate(${props.sideLeft ?? (props.place === 'right' ? props.rowWidth : -size().width)} ${size().top + columnTop()})`} />}</Show>
      </svg>
    </div>
  )
}

/**
 * A number, text or seed row edited in place on the canvas, drawn at the
 * row's own size with its screen-sized side part. The caller positions the
 * element at the row's top left and supplies only the row's magnification.
 */
export function CanvasRowField(
  props: CanvasRowFrameProps & {
    label: string
    value: string
    /** Display-only text after the input, excluded from selection and copying. */
    unit?: string
    onInput: (text: string) => void
    onKeyDown?: (event: KeyboardEvent) => void
    inputRef?: (element: HTMLInputElement) => void
    /** Use a one-row textarea to retain and navigate stored line breaks. */
    textareaRef?: (element: HTMLTextAreaElement) => void
    inputLabel: string
    inputInvalid?: boolean | undefined
    inputDescribedBy?: string | undefined
    placeholder?: string
    /** A number gets the minus and plus steppers. */
    onStep?: (direction: -1 | 1, fast: boolean) => void
    /** A slider's fill, from 0 to 1. */
    fill?: number
    /** A mark about the value, such as a seed's mode icon, shown before it. */
    mark?: JSX.Element
    /** Keep the canvas row's subgraph mark before its name while editing. */
    subgraphMark?: boolean
  },
) {
  const strings = useProductStrings()
  let fill: HTMLDivElement | undefined
  const [frameProps] = splitProps(props, CANVAS_ROW_FRAME_KEYS)
  let label!: HTMLSpanElement
  let input!: HTMLInputElement | HTMLTextAreaElement
  const flat = () => props.look === 'flat-title'
  const control = untrack(() => props.textareaRef === undefined ? (
    <input
      ref={(element) => { input = element; props.inputRef?.(element) }}
      class="dinkster-canvas-field-input"
      type="text"
      value={props.value}
      aria-label={props.inputLabel}
      aria-invalid={props.inputInvalid || undefined}
      aria-describedby={props.inputDescribedBy}
      placeholder={props.placeholder}
      autocomplete="off"
      spellcheck={false}
      onInput={(event) => props.onInput(event.currentTarget.value)}
      onKeyDown={(event) => props.onKeyDown?.(event)}
    />
  ) : (
    <ProductTextArea
      ref={(element) => { input = element; props.textareaRef?.(element) }}
      density="canvas"
      rows={1}
      wrap="off"
      value={props.value}
      aria-label={props.inputLabel}
      placeholder={props.placeholder}
      spellcheck={false}
      onInput={(event) => props.onInput(event.currentTarget.value)}
      onKeyDown={(event) => props.onKeyDown?.(event)}
    />
  ))
  onMount(() => {
    const ctx = document.createElement('canvas').getContext('2d')
    if (ctx === null) return
    let live = true
    const fit = (): void => {
      if (!live) return
      if (props.wrapLabel) {
        // A wrapping row's control is as wide as its content, so it shares the
        // name's line when both fit. Without field-sizing (Firefox) the control
        // would take its default width; give it the content width instead.
        if (CSS.supports('field-sizing', 'content')) return
        const style = getComputedStyle(input)
        ctx.font = `${props.value ? '' : 'italic '}${style.fontWeight} ${style.fontSize} ${style.fontFamily}`
        input.style.width = `${Math.ceil(measureWidth(ctx, props.value || props.placeholder || ''))
          + parseFloat(style.paddingLeft) + parseFloat(style.paddingRight)}px`
        return
      }
      const row = label.parentElement!
      row.dataset.fittedName = 'true'
      const font = getComputedStyle(label)
      ctx.font = `${font.fontWeight} ${font.fontSize} ${font.fontFamily}`
      const namePadding = parseFloat(font.paddingLeft) + parseFloat(font.paddingRight)
      const controlStyle = getComputedStyle(input)
      const controlPadding = parseFloat(controlStyle.paddingLeft) + parseFloat(controlStyle.paddingRight)
      const rowStyle = getComputedStyle(row)
      const reserve = Array.from(row.children).reduce((width, child) => child === label || child === input
        || getComputedStyle(child).position === 'absolute' ? width : width + (child as HTMLElement).offsetWidth, 0)
        + parseFloat(rowStyle.paddingLeft) + parseFloat(rowStyle.paddingRight)
      const gap = canvasPaintTokens.widget.labelValueGap
      const separation = Math.max(0, gap - parseFloat(font.paddingRight) - parseFloat(controlStyle.paddingLeft))
      const available = Math.max(0, row.clientWidth - reserve - namePadding - controlPadding - separation)
      const nameWidth = Math.ceil(measureWidth(ctx, props.label))
      ctx.font = `${controlStyle.fontWeight} ${controlStyle.fontSize} ${controlStyle.fontFamily}`
      const value = (props.value || props.placeholder || '').split('\n')[0]!
      const valueWidth = Math.min(measureWidth(ctx, value), Math.max(0, available - nameWidth))
      input.dataset.cut = String(measureWidth(ctx, value) > valueWidth)
      label.style.width = `${nameWidth + namePadding}px`
      input.style.width = `${valueWidth + controlPadding}px`
    }
    createEffect(() => { void [props.value, props.placeholder, props.label, props.rowWidth, props.mark, props.unit]; fit() })
    const observer = new ResizeObserver(fit)
    observer.observe(label.parentElement!)
    void document.fonts?.ready.then(fit)
    onCleanup(() => { live = false; observer.disconnect() })
  })
  // In the flat-title look the open field is its row's field grown by one
  // pixel on every side, so the fill spans the row's field inside that.
  createEffect(() => {
    if (fill)
      fill.style.width = flat()
        ? `${Math.max(0, Math.min(1, props.fill ?? 0)) * (props.rowWidth / (props.rowScale ?? 1) - 2)}px`
        : `${Math.max(0, Math.min(1, props.fill ?? 0)) * 100}%`
  })
  return (
    <CanvasRowFrame
      {...frameProps}
      {...(props.panelWidth === undefined ? {} : { panelWidth: props.panelWidth })}
      {...(props.wrapLabel === undefined ? {} : { wrapLabel: props.wrapLabel })}
      {...(props.panel === undefined ? {} : { panel: props.panel })}
      {...(props.panelPlace === undefined ? {} : { panelPlace: props.panelPlace })}
      {...(props.panelMaxHeight === undefined ? {} : { panelMaxHeight: props.panelMaxHeight })}
      steppers={props.onStep !== undefined}
    >
      <Show when={props.fill !== undefined}>
        <div
          ref={(element) => (fill = element)}
          class="dinkster-canvas-field-fill"
        />
      </Show>
      <Show when={props.onStep}>
        {(step) => (
          <button
            type="button"
            class="dinkster-canvas-field-step"
            tabindex="-1"
            aria-label={strings.fieldDecrease}
            onPointerDown={(event) => event.preventDefault()}
            onClick={(event) => step()(-1, event.shiftKey)}
          >
            <Show
              when={flat()}
              fallback={
                <Minus
                  class="dinkster-canvas-field-glyph"
                  aria-hidden="true"
                />
              }
            >
              <StepGlyph path={MINUS_PATH} />
            </Show>
          </button>
        )}
      </Show>
      <Show when={props.subgraphMark}>
        <span class="dinkster-canvas-field-name-mark" aria-hidden="true">
          <LucideBaseIcon iconNode={SUBGRAPH_ICON as IconNode} />
        </span>
      </Show>
      <span ref={label} class="dinkster-canvas-field-label">{props.label}</span>
      <Show when={props.mark}>
        <span class="dinkster-canvas-field-mark">{props.mark}</span>
      </Show>
      {control}
      <Show when={props.unit}>
        <span class="dinkster-canvas-field-unit" aria-hidden="true">{props.unit}</span>
      </Show>
      <Show when={props.onStep}>
        {(step) => (
          <button
            type="button"
            class="dinkster-canvas-field-step"
            tabindex="-1"
            aria-label={strings.fieldIncrease}
            onPointerDown={(event) => event.preventDefault()}
            onClick={(event) => step()(1, event.shiftKey)}
          >
            <Show
              when={flat()}
              fallback={
                <Plus
                  class="dinkster-canvas-field-glyph"
                  aria-hidden="true"
                />
              }
            >
              <StepGlyph path={PLUS_PATH} />
            </Show>
          </button>
        )}
      </Show>
    </CanvasRowFrame>
  )
}

/**
 * The keyboard is on a row and nothing is open: the open field's outline on
 * the row's box, with the row's side part. At small zoom the caller supplies
 * a readable closed row; otherwise the frame leaves the painted row clear.
 */
export function CanvasRowFocus(
  props: CanvasRowFrameProps & {
    /** A side part that only explains, such as what a wire brings: no focus outline. */
    neutral?: boolean
    readout?: { readonly label: string; readonly value: string; readonly choice?: boolean; readonly onOpen: () => void } | undefined
  },
) {
  const strings = useProductStrings()
  return <Show when={props.readout} fallback={<CanvasRowFrame {...props} focus />}>
    {(readout) => <CanvasRowFrame {...props} focus>
      <button type="button" class="dinkster-canvas-closed-row-open" tabindex="-1"
        aria-label={readout().label === '' ? readout().value : formatProductString(strings.fieldLabelValue, { label: readout().label, value: readout().value })}
        onPointerDown={(event) => event.preventDefault()} onClick={() => readout().onOpen()}>
        <span class="dinkster-canvas-field-label">{readout().label}</span>
        <span class="dinkster-canvas-closed-row-value">{readout().value}</span>
        <Show when={readout().choice}>
          <span class="dinkster-canvas-closed-row-chevron"><StepGlyph path={CHEVRON_PATH} /></span>
        </Show>
      </button>
    </CanvasRowFrame>}
  </Show>
}

/*
 * The canvas draws the minus and plus as round-capped 1px lines, centred
 * 12.5px from the field's ends and half a pixel below its middle, so each
 * lands on whole pixels. These paths draw the same lines in the 24px stepper
 * zones at each end of the row's field.
 */
const MINUS_PATH = 'M9.5 12.5H15.5'
const PLUS_PATH = 'M8.5 12.5H14.5M11.5 9.5V15.5'

/** The chevron the canvas draws at a choice row's end, in the stepper's 24px zone. */
const CHEVRON_PATH = 'M8.5 10.5L11.5 13.5L14.5 10.5'

/**
 * A row drawn as the canvas draws it while closed, for rows the canvas does
 * not paint itself, such as an editor's own: a number with its minus and
 * plus (given `onStep`), a choice with its chevron (`choice`), or a line of
 * text. Pressing the row opens it; the caller lays the open field or list
 * over it.
 */
export function CanvasClosedRow(props: {
  label: string
  value: string
  onOpen: () => void
  onStep?: (direction: -1 | 1, fast: boolean) => void
  onDragStart?: () => (distance: number, fast: boolean) => void
  /**
   * Names minus and plus and makes them reachable by keyboard, for a row
   * outside a node, with optional shortcut chips in the tooltip.
   */
  steps?: {
    readonly decrease: { readonly label: string; readonly shortcut?: string | undefined }
    readonly increase: { readonly label: string; readonly shortcut?: string | undefined }
  }
  choice?: boolean
}) {
  const strings = useProductStrings()
  let drag: { id: number; x: number; update: (distance: number, fast: boolean) => void } | undefined
  let moved = false
  const stepper = (direction: -1 | 1) => {
    const named = () => props.steps?.[direction < 0 ? 'decrease' : 'increase']
    return (
      <button type="button" class="dinkster-canvas-field-step" tabindex={named() === undefined ? -1 : 0}
        aria-label={named()?.label ?? (direction < 0 ? strings.fieldDecrease : strings.fieldIncrease)}
        data-tooltip-label={named()?.label} data-tooltip-shortcut={named()?.shortcut}
        onClick={(event) => props.onStep?.(direction, event.shiftKey)}>
        <StepGlyph path={direction < 0 ? MINUS_PATH : PLUS_PATH} />
      </button>
    )
  }
  return (
    <Show when={props.onStep} fallback={
      <button type="button" class="dinkster-canvas-field-row dinkster-canvas-closed-row" data-steppers="false"
        {...(props.choice === true ? { 'aria-haspopup': 'listbox' as const } : {})} onClick={() => props.onOpen()}>
        <span class="dinkster-canvas-field-label" data-tooltip-label={props.label} data-tooltip-visible-label>{props.label}</span>
        <span class="dinkster-canvas-closed-row-value">{props.value}</span>
        <Show when={props.choice === true}>
          <span class="dinkster-canvas-closed-row-chevron"><StepGlyph path={CHEVRON_PATH} /></span>
        </Show>
      </button>
    }>
      <div class="dinkster-canvas-field-row dinkster-canvas-closed-row" data-steppers="true">
        {stepper(-1)}
        <button type="button" class="dinkster-canvas-closed-row-open" aria-label={props.label === '' ? props.value : formatProductString(strings.fieldLabelValue, { label: props.label, value: props.value })}
          data-slide={!!props.onDragStart}
          onPointerDown={(event) => {
            if (event.button !== 0 || !props.onDragStart || drag) return
            moved = false
            drag = { id: event.pointerId, x: event.clientX, update: props.onDragStart() }
            event.currentTarget.setPointerCapture(event.pointerId)
          }}
          onPointerMove={(event) => {
            if (drag?.id !== event.pointerId) return
            const distance = event.clientX - drag.x
            if (!moved && Math.abs(distance) < 4) return
            moved = true
            drag.update(distance, event.shiftKey)
          }}
          onLostPointerCapture={(event) => { if (drag?.id === event.pointerId) drag = undefined }}
          onClick={(event) => {
            if (!moved || event.detail === 0) props.onOpen()
          }}>
          <span class="dinkster-canvas-field-label" data-tooltip-label={props.label} data-tooltip-visible-label>{props.label}</span>
          <span class="dinkster-canvas-closed-row-value">{props.value}</span>
        </button>
        {stepper(1)}
      </div>
    </Show>
  )
}

function StepGlyph(props: { path: string }) {
  return (
    <svg
      class="dinkster-canvas-field-step-glyph"
      viewBox="0 0 24 24"
      aria-hidden="true"
    >
      <path d={props.path} />
    </svg>
  )
}

/** Prefer a name's separators before falling back to breaking an oversized run. */
export function canvasSideText(value: JSX.Element): JSX.Element {
  return typeof value === 'string'
    ? value.split(/(?<=[_./-])/u).map((part) => <>{part}<wbr /></>)
    : value
}

/**
 * The side part's reading and controls stay together. Changing messages
 * follow them, or precede them when the part grows above its row.
 */
export function CanvasSidePart(props: {
  result?: JSX.Element
  note?: string
  problem?: JSX.Element
  /** Id of the problem line, so the field can name it as its error. */
  problemId?: string
  children?: JSX.Element
  facts?: readonly CanvasSideFact[]
  help?: JSX.Element
  messages?: JSX.Element
  /** The field's switchable looks, shown last. */
  representation?: CanvasSideRepresentationProps
}) {
  const group = (fact: CanvasSideFact) => fact.transient ? 'messages' : 'opening'
  const facts = (name: 'opening' | 'messages') => (
    <Show when={props.facts?.some((fact) => group(fact) === name)}>
      <dl class="dinkster-canvas-side-facts">
        <For each={props.facts?.filter((fact) => group(fact) === name)}>
          {(fact) => (
            <div class="dinkster-canvas-side-fact" data-unbounded={fact.unbounded === true} data-hidden={fact.hidden === true} aria-hidden={fact.hidden === true ? 'true' : undefined} inert={fact.hidden === true}>
              <dt>{fact.key}</dt>
              <dd>
                <Show when={fact.alternatives} fallback={canvasSideText(fact.value)}>
                  {(alternatives) => <CanvasSideAlternatives alternatives={alternatives()}>{fact.value}</CanvasSideAlternatives>}
                </Show>
              </dd>
            </div>
          )}
        </For>
      </dl>
    </Show>
  )
  return (
    <>
      <div class="dinkster-canvas-side-controls">
        <Show when={props.result}>
          <div class="dinkster-canvas-side-reading">{canvasSideText(props.result)}</div>
        </Show>
        {props.children}
        {facts('opening')}
        <Show when={props.help}>
          <div class="dinkster-canvas-side-help">{canvasSideText(props.help)}</div>
        </Show>
        <Show when={props.representation}>
          {(representation) => <CanvasSideRepresentation {...representation()} />}
        </Show>
      </div>
      <div class="dinkster-canvas-side-messages">
        <Show when={props.problem}>
          <p class="dinkster-canvas-side-problem" role="alert" id={props.problemId}>
            <CircleAlert class="dinkster-canvas-side-problem-glyph" aria-hidden="true" />
            <span>{canvasSideText(props.problem)}</span>
          </p>
        </Show>
        <Show when={props.note}>
          <p class="dinkster-canvas-side-kept">{canvasSideText(props.note)}</p>
        </Show>
        {facts('messages')}
        {props.messages}
      </div>
    </>
  )
}

/** Reserve the widest and tallest wrapped alternative before a control changes its text. */
export function CanvasSideAlternatives(props: {
  alternatives: readonly JSX.Element[]
  children?: JSX.Element
}) {
  return (
    <div class="dinkster-canvas-side-alternatives">
      <For each={props.alternatives}>
        {(alternative) => <div class="dinkster-canvas-side-alternative" aria-hidden="true" inert>{canvasSideText(alternative)}</div>}
      </For>
      <div class="dinkster-canvas-side-current">{canvasSideText(props.children)}</div>
    </div>
  )
}

export interface CanvasSideRepresentationProps {
  /** The declared looks, by id with their display names, in declared order. */
  readonly choices: readonly { readonly id: string; readonly label: string }[]
  /** The chosen look. */
  readonly selected: string
  /** A sentence about the look drawn now, such as a fallback while a range is unknown. */
  readonly note?: string
  /** Show every choice at once, as the list looks while it is open. */
  readonly expanded?: boolean
  readonly onChoose: (id: string) => void
}

/**
 * The lines a wired row that cannot show an arriving value gives when it is
 * clicked: why nothing arrives or the arriving value is unknown, and the stored value
 * that comes back when the wire is removed.
 */
export function CanvasRowAbsence(props: { state: 'nothing' | 'unknown'; stored: string }) {
  const strings = useProductStrings()
  return (
    <>
      <p class="dinkster-canvas-side-result">
        {props.state === 'nothing'
          ? strings.fieldNothingArrives
          : strings.fieldUnknownArrival}
      </p>
      <p class="dinkster-canvas-side-result">{canvasSideText(formatProductString(strings.fieldStored, { value: props.stored }))}</p>
    </>
  )
}

/**
 * The control at the end of the side part that switches how a field is
 * drawn, such as Number or Slider. It changes the view only, never the value.
 */
export function CanvasSideRepresentation(props: CanvasSideRepresentationProps) {
  const strings = useProductStrings()
  const [open, setOpen] = createSignal(props.expanded === true)
  const [query, setQuery] = createSignal('')
  const [highlight, setHighlight] = createSignal<number>()
  const [listHeight, setListHeight] = createSignal(0)
  const [headingSize, setHeadingSize] = createSignal({ width: 0, height: 0 }, {
    equals: (a, b) => a.width === b.width && a.height === b.height,
  })
  const [mount, setMount] = createSignal<HTMLElement>()
  const [position, setPosition] = createSignal({ x: 0, y: 0, width: 0, scale: 1, listPlace: 'below' as 'below' | 'above', listMaxHeight: 0 })
  let line!: HTMLDivElement
  let popup: HTMLDivElement | undefined
  createEffect(() => {
    const labels = props.choices.map((choice) => choice.label)
    let disposed = false
    const size = (): void => {
      if (disposed || !line) return
      const label = line.querySelector<HTMLElement>('.dinkster-canvas-field-label')!
      const value = line.querySelector<HTMLElement>('.dinkster-canvas-closed-row-value')!
      const chevron = line.querySelector<HTMLElement>('.dinkster-canvas-closed-row-chevron')!
      const context = document.createElement('canvas').getContext('2d')!
      const font = getComputedStyle(value)
      context.font = `${font.fontWeight} ${font.fontSize} ${font.fontFamily}`
      const widest = Math.max(...labels.map((text) => context.measureText(text).width))
      const labelFont = getComputedStyle(label)
      context.font = `${labelFont.fontWeight} ${labelFont.fontSize} ${labelFont.fontFamily}`
      const labelWidth = context.measureText(label.textContent ?? '').width +
        parseFloat(labelFont.paddingLeft) + parseFloat(labelFont.paddingRight)
      const row = getComputedStyle(label.parentElement!)
      const inset = parseFloat(row.borderLeftWidth) + parseFloat(row.borderRightWidth) +
        parseFloat(row.paddingLeft) + parseFloat(row.paddingRight)
      // The shared row reserves at most half its width for the label.
      line.style.minWidth = `${Math.ceil(inset + Math.max(labelWidth * 2,
        labelWidth + widest + parseFloat(font.paddingLeft) + parseFloat(font.paddingRight) + chevron.offsetWidth))}px`
    }
    queueMicrotask(size)
    void document.fonts.ready.then(size)
    onCleanup(() => { disposed = true })
  })
  const choices = () => props.choices.filter((choice) => choice.label.toLowerCase().includes(query().toLowerCase()))
  const close = (restoreFocus = true): void => {
    setOpen(false)
    if (restoreFocus) line.querySelector('button')?.focus()
  }
  const choose = (index: number): void => {
    const choice = choices()[index]
    if (choice === undefined) return
    close()
    if (choice.id !== props.selected) props.onChoose(choice.id)
  }
  const show = (): void => {
    setQuery('')
    setHighlight(Math.max(0, props.choices.findIndex((choice) => choice.id === props.selected)))
    setOpen(true)
  }
  const place = (): void => {
    const parent = mount()
    if (!open() || !parent) return
    const box = line.getBoundingClientRect()
    const scale = box.width / line.offsetWidth
    const origin = parent.getBoundingClientRect()
    const boundaryElement = parent.closest('.widget-popover-layer, .dinkster-canvas-example-stage')
    const boundary = boundaryElement?.getBoundingClientRect()
    const example = boundaryElement?.matches('.dinkster-canvas-example-stage') === true
    const view = window.visualViewport
    const left = example ? boundary!.left : Math.max(boundary?.left ?? 0, view?.offsetLeft ?? 0)
    const top = example ? boundary!.top : Math.max(boundary?.top ?? 0, view?.offsetTop ?? 0)
    const right = example ? boundary!.right : Math.min(boundary?.right ?? window.innerWidth, (view?.offsetLeft ?? 0) + (view?.width ?? window.innerWidth))
    const bottom = example ? boundary!.bottom : Math.min(boundary?.bottom ?? window.innerHeight, (view?.offsetTop ?? 0) + (view?.height ?? window.innerHeight))
    const bounds = { x: left, y: top, width: right - left, height: bottom - top }
    const menu = canvasListBox(box, bounds, headingSize(), scale)
    const layout = canvasListLayout(menu,
      bounds, listHeight() * scale, { width: 0, height: 0 }, 1)
    setPosition({ x: (menu.x - origin.left) / scale, y: (layout.rowTop - origin.top) / scale,
      width: menu.width / scale, scale, listPlace: layout.listPlace, listMaxHeight: (layout.listMaxHeight ?? listHeight() * scale) / scale })
  }
  createEffect(() => { void [open(), listHeight(), headingSize(), mount()]; queueMicrotask(place) })
  createEffect(() => {
    const current = position()
    if (popup) { popup.style.left = `${current.x}px`; popup.style.top = `${current.y}px` }
  })
  onMount(() => {
    setMount(line.closest<HTMLElement>('.dinkster-canvas-field') ?? document.body)
    const outside = (event: PointerEvent): void => {
      if (event.target instanceof Node && !line.contains(event.target) && !popup?.contains(event.target)) close(false)
    }
    const observer = new ResizeObserver(place)
    observer.observe(line)
    const movement = new MutationObserver(place)
    const field = mount()
    if (field) movement.observe(field, { attributes: true, attributeFilter: ['style', 'data-place'] })
    const side = line.closest('.dinkster-canvas-field-side')
    if (side) movement.observe(side, { attributes: true, attributeFilter: ['style'] })
    document.addEventListener('pointerdown', outside, true)
    window.addEventListener('resize', place)
    window.addEventListener('scroll', place, true)
    window.visualViewport?.addEventListener('resize', place)
    onCleanup(() => {
      observer.disconnect()
      movement.disconnect()
      document.removeEventListener('pointerdown', outside, true)
      window.removeEventListener('resize', place)
      window.removeEventListener('scroll', place, true)
      window.visualViewport?.removeEventListener('resize', place)
    })
  })
  return (
    <div class="dinkster-canvas-side-representation">
      <div ref={line} class="dinkster-canvas-side-representation-line" data-open={open()}>
        <CanvasClosedRow
          label={strings.fieldDisplay}
          value={props.choices.find((choice) => choice.id === props.selected)?.label ?? props.selected}
          choice
          onOpen={show}
        />
      </div>
      <Show when={open() && mount()}>
        <Portal mount={mount()!}>
          <div ref={popup} class="dinkster-canvas-side-representation-list">
            <CanvasRowList
              rowWidth={position().width}
              onHeadingSize={setHeadingSize}
              place="right"
              label={strings.fieldDisplay}
              query={query()}
              onQuery={(text) => { setQuery(text); setHighlight(0) }}
              inputLabel={strings.fieldDisplay}
              options={choices().map((choice) => ({ key: choice.id, label: choice.label, saved: choice.id === props.selected }))}
              {...(highlight() === undefined ? {} : { highlight: highlight()! })}
              onHighlight={setHighlight}
              onPick={choose}
              empty={strings.fieldNoMatchingDisplays}
              listPlace={position().listPlace}
              listMaxHeight={position().listMaxHeight}
              onListSize={setListHeight}
              inputRef={(input) => { if (props.expanded !== true) queueMicrotask(() => input.focus()) }}
              onKeyDown={(event) => {
                if (event.isComposing) return
                if (['Escape', 'Tab', 'Enter', 'ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) event.stopPropagation()
                if (event.key === 'Escape') { event.preventDefault(); close() }
                else if (event.key === 'Tab') close(false)
                else if (event.key === 'Enter') { event.preventDefault(); if (highlight() !== undefined) choose(highlight()!) }
                else if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) {
                  event.preventDefault()
                  const next = event.key === 'Home' ? 0 : event.key === 'End' ? choices().length - 1
                    : (highlight() ?? (event.key === 'ArrowDown' ? -1 : choices().length)) + (event.key === 'ArrowDown' ? 1 : -1)
                  setHighlight(choices().length === 0 ? undefined : Math.max(0, Math.min(choices().length - 1, next)))
                }
              }}
            />
          </div>
        </Portal>
      </Show>
      <Show when={props.note}>
        <p class="dinkster-canvas-side-representation-note">{props.note}</p>
      </Show>
    </div>
  )
}

/** The side part's link, such as the default that puts the default back. */
export function CanvasSideLink(props: {
  children: JSX.Element
  onClick: (event: MouseEvent) => void
  label?: string | undefined
  ref?: (element: HTMLButtonElement) => void
  expanded?: boolean
  controls?: string | undefined
}) {
  return (
    <button
      ref={props.ref}
      type="button"
      class="dinkster-canvas-side-link"
      aria-label={props.label}
      aria-expanded={props.expanded}
      aria-controls={props.controls}
      onPointerDown={(event) => event.preventDefault()}
      onClick={(event) => props.onClick(event)}
    >
      <span>{canvasSideText(props.children)}</span>
    </button>
  )
}

/**
 * A field row inside a side part, drawn as the canvas draws one on a node:
 * the name on the left and the value on the right, with the minus and plus
 * on a number, a chevron on a choice and a switch on a toggle. Pressing the
 * row opens it as a row on a node opens; the minus and plus step it.
 */
export function CanvasSideRow(props: {
  label: string
  value: string
  kind: 'number' | 'choice' | 'toggle' | 'text'
  /** A toggle's state. */
  on?: boolean
  onOpen: (row: HTMLElement) => void
  onStep?: (direction: -1 | 1, fast: boolean) => void
  testId?: string
}) {
  const strings = useProductStrings()
  let row!: HTMLDivElement
  const step = (direction: -1 | 1) => (
    <Show when={props.onStep}>
      {(onStep) => (
        <button
          type="button"
          class="dinkster-canvas-side-row-step"
          tabindex="-1"
          aria-label={formatProductString(direction < 0 ? strings.fieldDecreaseNamed : strings.fieldIncreaseNamed, { label: props.label })}
          onPointerDown={(event) => event.preventDefault()}
          onClick={(event) => onStep()(direction, event.shiftKey)}
        >
          <StepGlyph path={direction < 0 ? MINUS_PATH : PLUS_PATH} />
        </button>
      )}
    </Show>
  )
  return (
    <div
      ref={(element) => (row = element)}
      class="dinkster-canvas-side-row"
      data-kind={props.kind}
      data-steppers={props.onStep !== undefined}
    >
      {step(-1)}
      <button
        type="button"
        class="dinkster-canvas-side-row-open"
        data-testid={props.testId}
        {...(props.kind === 'toggle' ? { 'aria-pressed': props.on === true } : {})}
        onClick={() => props.onOpen(row)}
      >
        <span class="dinkster-canvas-side-row-label">{props.label}</span>
        <Show
          when={props.kind === 'toggle'}
          fallback={<span class="dinkster-canvas-side-row-value">{props.value}</span>}
        >
          <span
            class="dinkster-canvas-side-row-switch"
            data-on={props.on === true}
            aria-hidden="true"
          />
        </Show>
        <Show when={props.kind === 'choice'}>
          <ChevronDown class="dinkster-canvas-side-row-chevron" aria-hidden="true" />
        </Show>
      </button>
      {step(1)}
    </div>
  )
}

/**
 * The buttons that end a side part, such as Cancel and Apply, sharing one line.
 */
export function CanvasSideActions(props: {
  actions: readonly {
    readonly label: string
    readonly onClick: () => void
    readonly primary?: boolean
    readonly disabled?: boolean
    readonly testId?: string
  }[]
}) {
  return (
    <div class="dinkster-canvas-side-actions">
      {/* By place, so a button stays the same element while its state changes under a press. */}
      <Index each={props.actions}>
        {(action) => (
          <ProductButton
            type="button"
            intent={action().primary === true ? 'add' : 'neutral'}
            data-testid={action().testId}
            disabled={action().disabled === true}
            onClick={() => action().onClick()}
          >
            {action().label}
          </ProductButton>
        )}
      </Index>
    </div>
  )
}

export type CanvasSeedMode = 'fixed' | 'increment' | 'decrement' | 'randomize'

/** The mode's arrow follows numbers up/down and choices next/previous. */
export function CanvasSeedModeIcon(props: {
  mode: CanvasSeedMode
  choice?: boolean
}) {
  const icon = () =>
    props.choice && props.mode === 'increment'
      ? ArrowDown
      : props.choice && props.mode === 'decrement'
        ? ArrowUp
        : SEED_MODE_ICONS[props.mode]
  return (
    <Dynamic
      component={icon()}
      class="dinkster-canvas-field-glyph"
      aria-label={props.mode}
      role="img"
    />
  )
}

const SEED_MODES: readonly CanvasSeedMode[] = [
  'fixed',
  'increment',
  'decrement',
  'randomize',
]

const SEED_MODE_ICONS = {
  fixed: Lock,
  increment: ArrowUp,
  decrement: ArrowDown,
  randomize: Dice5,
} as const

/**
 * A seed's four after-run modes as one line of icons, the current one marked,
 * with the meaning of the current mode, or of the icon under the pointer or
 * keyboard focus, on the line below. Then "new seed".
 */
export function CanvasSideModes(props: {
  current: CanvasSeedMode
  /** The field's step, as shown in "1 more after each run". */
  step: string
  onMode: (mode: CanvasSeedMode) => void
  onNewSeed: () => void
}) {
  const strings = useProductStrings()
  const [pointed, setPointed] = createSignal<CanvasSeedMode>()
  const meaning = (mode: CanvasSeedMode) =>
    mode === 'randomize'
      ? strings.fieldSeedRandomize
      : mode === 'fixed'
        ? strings.fieldSeedFixed
        : formatProductString(mode === 'increment' ? strings.fieldSeedIncrement : strings.fieldSeedDecrement, { step: props.step })
  return (
    <div class="dinkster-canvas-side-modes">
      <div
        class="dinkster-canvas-side-mode-icons"
        role="group"
        aria-label={strings.fieldAfterRun}
      >
        <For each={SEED_MODES}>
          {(mode) => {
            const Icon = SEED_MODE_ICONS[mode]
            return (
              <button
                type="button"
                class="dinkster-canvas-side-mode"
                aria-label={mode === 'fixed' ? strings.fieldModeFixed : mode === 'increment' ? strings.fieldModeIncrement : mode === 'decrement' ? strings.fieldModeDecrement : strings.fieldModeRandomize}
                aria-pressed={mode === props.current}
                onPointerDown={(event) => event.preventDefault()}
                onPointerEnter={() => setPointed(mode)}
                onPointerLeave={() => setPointed(undefined)}
                onFocus={() => setPointed(mode)}
                onBlur={() => setPointed(undefined)}
                onClick={() => props.onMode(mode)}
              >
                <Icon
                  class="dinkster-canvas-side-mode-glyph"
                  aria-hidden="true"
                />
              </button>
            )
          }}
        </For>
      </div>
      <CanvasSideAlternatives alternatives={SEED_MODES.map((mode) => (
        <p class="dinkster-canvas-side-mode-meaning">{meaning(mode)}</p>
      ))}>
        <p class="dinkster-canvas-side-mode-meaning">
          {meaning(pointed() ?? props.current)}
        </p>
      </CanvasSideAlternatives>
      <CanvasSideLink onClick={() => props.onNewSeed()}>
        {strings.fieldNewSeed}
      </CanvasSideLink>
    </div>
  )
}
