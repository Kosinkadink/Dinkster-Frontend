import { createEffect, createSignal, onCleanup, type Accessor } from 'solid-js'
import { canvasSideLayout, type CanvasBox, type CanvasSideLayout, type CanvasSideSize } from '@dinkster/ui'

/** A row's field box on the canvas, in world coordinates. */
export interface RowBox {
  readonly rect: { readonly x: number; readonly y: number; readonly width: number; readonly height: number }
  /** A screen-sized editor anchors to the row without magnifying its controls. */
  readonly editorWidth?: number
  readonly look: 'original' | 'flat-title'
  /** World y of the node's top and bottom edges, for a side part placed over or under the node. */
  readonly nodeTop: number
  readonly nodeBottom: number
  /** Omitted for standalone fields that have no surrounding node. */
  readonly nodeLeft?: number
  readonly nodeRight?: number
  /** Ends of the horizontal line that can join a side part without crossing another cell. */
  readonly sideEdges?: { readonly left: boolean; readonly right: boolean }
}

/** Keep an in-row control's pending and problem state in its DOM semantics. */
export function bindRowProblem(control: () => HTMLInputElement | HTMLTextAreaElement | undefined, pending: () => boolean, problem: () => string | undefined, problemId: string): void {
  createEffect(() => { const input = control(); if (input !== undefined) input.readOnly = pending() })
  createEffect(() => {
    const input = control()
    if (input === undefined) return
    if (problem() === undefined) {
      input.removeAttribute('aria-invalid')
      input.removeAttribute('aria-errormessage')
    } else {
      input.setAttribute('aria-invalid', 'true')
      input.setAttribute('aria-errormessage', problemId)
    }
  })
}

export interface RowPlacement extends CanvasSideLayout {
  readonly node: { readonly left: number; readonly right: number }
  readonly sideEdges?: RowBox['sideEdges']
  /** Width of the box in screen pixels. */
  readonly rowWidth: number
  readonly panelWidth: number
  /** Magnification of the editable row, not its list or side part. */
  readonly rowScale: number
  readonly screen: CanvasBox
  readonly scale: number
}

/**
 * Where an open field, or a row the keyboard is on, sits on screen and where
 * its side part goes. In the flat-title look the box is the row's field
 * grown by one pixel on every side, so its outline sits half in the gap
 * between rows. Editable rows follow zoom above normal size; their lists
 * and side parts stay screen-sized. `bounds` is the visible canvas, in the same
 * coordinates as the viewport. `closed` keeps the painted row's width when
 * zoomed out, since the focus outline has no input needing normal size.
 */
export function rowPlacement(
  row: RowBox,
  viewport: { readonly x: number; readonly y: number; readonly scale: number },
  bounds: CanvasBox,
  side: CanvasSideSize,
  closed = false,
): RowPlacement {
  const grow = row.look === 'flat-title' ? 1 : 0
  const scale = viewport.scale
  const zoom = closed ? scale : row.editorWidth === undefined ? Math.max(1, scale) : 1
  const rowWidth = (!closed ? row.editorWidth : undefined) ?? (row.rect.width + grow * 2)
  const screen = {
    x: row.rect.x * scale + viewport.x - grow * zoom,
    y: row.rect.y * scale + viewport.y - grow * zoom,
    width: rowWidth * zoom,
    height: (row.rect.height + grow * 2) * zoom,
  }
  if (!closed) {
    screen.width = Math.min(screen.width, bounds.width)
    screen.height = Math.min(screen.height, bounds.height)
    screen.x = Math.max(bounds.x, Math.min(screen.x, bounds.x + bounds.width - screen.width))
    screen.y = Math.max(bounds.y, Math.min(screen.y, bounds.y + bounds.height - screen.height))
  }
  // Side parts use screen pixels even when their row magnifies.
  const node = { left: (row.nodeLeft ?? row.rect.x) * scale + viewport.x, right: (row.nodeRight ?? row.rect.x + row.rect.width) * scale + viewport.x }
  return {
    node,
    ...(row.sideEdges === undefined ? {} : { sideEdges: row.sideEdges }),
    rowWidth: screen.width,
    panelWidth: Math.min(rowWidth, bounds.width),
    rowScale: closed ? 1 : zoom,
    screen,
    scale: Math.min(1, scale),
    ...canvasSideLayout(screen, bounds, side, Math.min(1, scale), node),
  }
}

/**
 * The part of a canvas element the user can see, kept current as it
 * resizes: whatever the window's visible area, such as an on-screen
 * keyboard, cuts off is left out. Coordinates are from the element's
 * rounded page position, where the canvas draws and `placeRow` places.
 */
export function visibleCanvas(element: HTMLElement | undefined): Accessor<CanvasBox> {
  const measure = (): CanvasBox => {
    if (element === undefined) return { x: 0, y: 0, width: Infinity, height: Infinity }
    const box = element.getBoundingClientRect()
    const view = window.visualViewport
    const dx = box.left - Math.round(box.left)
    const dy = box.top - Math.round(box.top)
    const top = Math.max(0, (view?.offsetTop ?? 0) - box.top)
    const bottom = Math.min(box.height, (view ? view.offsetTop + view.height : window.innerHeight) - box.top)
    return { x: dx, y: top + dy, width: box.width, height: Math.max(0, bottom - top) }
  }
  const [bounds, setBounds] = createSignal(measure(), {
    equals: (a, b) => a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height,
  })
  if (element !== undefined) {
    const update = (): void => { setBounds(measure()) }
    const observer = new ResizeObserver(update)
    observer.observe(element)
    window.visualViewport?.addEventListener('resize', update)
    window.visualViewport?.addEventListener('scroll', update)
    onCleanup(() => {
      observer.disconnect()
      window.visualViewport?.removeEventListener('resize', update)
      window.visualViewport?.removeEventListener('scroll', update)
    })
  }
  return bounds
}

/**
 * Puts an unscaled control at its row's screen position, compensating for
 * the canvas bitmap's rounded page origin.
 */
export function placeRow(element: HTMLElement, placement: RowPlacement): void {
  const parent = element.offsetParent?.getBoundingClientRect()
  const fx = parent ? parent.left - Math.round(parent.left) : 0
  const fy = parent ? parent.top - Math.round(parent.top) : 0
  const screen = { x: placement.screen.x - fx, y: placement.screen.y - fy }
  element.style.left = `${screen.x}px`
  element.style.top = `${screen.y}px`
}
