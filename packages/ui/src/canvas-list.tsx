import {
  For,
  Show,
  createEffect,
  createUniqueId,
  onCleanup,
  onMount,
  type JSX,
} from 'solid-js'
import Check from 'lucide-solid/icons/check'
import ChevronLeft from 'lucide-solid/icons/chevron-left'
import ChevronRight from 'lucide-solid/icons/chevron-right'
import CircleAlert from 'lucide-solid/icons/circle-alert'
import { placeFloatingSurface } from '@dinkster/core/floating-surface'
import { canvasPaintTokens, paintRepeatChoice } from '@dinkster/canvas'
import type { LucideIcon } from 'lucide-solid'
import { createListPointer } from './list-pointer.js'
import { ProductButton, ProductRetryButton } from './controls.js'
import { ProductScrollbar } from './scroll.js'
import { ProductImage } from './image.js'
import { ProductSearchTypeLabel } from './search.js'
import {
  CanvasRowFrame,
  CanvasRowField,
  canvasSideLayout,
  canvasSideText,
  type CanvasBox,
  type CanvasSideLayout,
  type CanvasSidePlace,
  type CanvasSideSize,
} from './canvas-field.js'

/**
 * A separate file-list surface below a field. Boxes are in screen pixels;
 * the caller positions the unscaled parent at the row's top left.
 */
export function CanvasRowPopup(props: {
  readonly row: CanvasBox
  readonly bounds: CanvasBox
  readonly scale: number
  readonly width?: number
  readonly children: JSX.Element
}) {
  let popup!: HTMLDivElement
  let viewport!: HTMLDivElement
  const place = () => {
    const zoom = Math.max(1, props.scale)
    const row = props.row
    const bounds = props.bounds
    const width = Math.min(bounds.width, Math.max(340, props.width ?? row.width / zoom))
    popup.style.width = `${width}px`
    const placed = placeFloatingSurface({
      surface: { width, height: viewport.scrollHeight + popup.offsetHeight - viewport.clientHeight },
      anchor: { left: row.x, top: row.y, right: row.x + row.width, bottom: row.y + row.height },
      bounds: { left: bounds.x, top: bounds.y, right: bounds.x + bounds.width, bottom: bounds.y + bounds.height },
      direction: 'block',
      margin: 0,
      gap: 0,
    })
    popup.style.left = `${placed.left - row.x}px`
    popup.style.top = `${placed.top - row.y}px`
    popup.style.width = `${placed.width}px`
    popup.style.maxHeight = `${placed.maxHeight}px`
  }
  createEffect(place)
  onMount(() => {
    const observer = new ResizeObserver(place)
    observer.observe(popup)
    if (viewport.firstElementChild) observer.observe(viewport.firstElementChild)
    onCleanup(() => observer.disconnect())
  })
  return <div ref={popup} class="dinkster-canvas-row-popup dinkster-scroll-frame">
    <div ref={viewport} class="dinkster-scroll-viewport">{props.children}</div>
    <ProductScrollbar target={() => viewport} outside />
  </div>
}

/** One entry of a list opened in a row. */
export interface CanvasListOption {
  /** Unique among the entries; names the entry's element. */
  readonly key: string
  readonly label: string
  readonly labelContent?: JSX.Element
  /** Quiet text following the name, without changing its strength. */
  readonly suffix?: string
  /** A second line, such as the folder or information of a matching leaf. */
  readonly detail?: string
  /** A folder opens without storing; "back" returns to its parent. */
  readonly kind?: 'option' | 'folder' | 'back'
  /** The stored value: drawn with a check. */
  readonly saved?: boolean
  /** An unavailable entry stays visible but cannot be picked. */
  readonly disabled?: boolean
}

/** Repeat choices use the same fork drawing as the pin's wall button. */
export function ProductRepeatChoiceLabel(props: {
  value: string
  label: string
  color: string
  shape: 'circle' | 'diamond'
}) {
  const paint = (mark: HTMLCanvasElement) => createEffect(() => {
    const width = canvasPaintTokens.region.wallWidth
    const height = canvasPaintTokens.region.markHeight
    const ratio = globalThis.devicePixelRatio || 1
    mark.width = width * ratio
    mark.height = height * ratio
    mark.style.width = `${width}px`
    mark.style.height = `${height}px`
    const context = mark.getContext('2d')
    if (!context) return
    context.scale(ratio, ratio)
    paintRepeatChoice(context, props.value, 0, height / 2, width, props.color)
  })
  return <span class="dinkster-repeat-choice-label">
    <canvas ref={paint} class="dinkster-repeat-choice-mark" aria-hidden="true" />
    <ProductSearchTypeLabel label={props.label} direction="takes" color={props.color} shape={props.shape} />
  </span>
}

/** A small filled action at the foot of a list or on its status line. */
export interface CanvasListAction {
  readonly id: string
  readonly label: string
  readonly icon: LucideIcon
  readonly disabled?: boolean
  readonly retry?: boolean
  readonly pending?: boolean
  readonly onClick: () => void
}

/**
 * The line that says what the list is doing: on the footer line before the
 * actions while there are options, in the options' place while there are none.
 */
export interface CanvasListStatus {
  readonly tone: 'busy' | 'notice' | 'warning' | 'error'
  readonly text: string
  readonly action?: CanvasListAction
}

/** The most entries a list shows before it scrolls. */
export const CANVAS_LIST_ROWS = 8

/** Fits a menu's complete heading before wrapping, at a screen-pixel cap. */
export function canvasListBox(row: CanvasBox, bounds: CanvasBox, heading: CanvasSideSize, scale: number): CanvasBox {
  const width = Math.min(bounds.width, Math.max(row.width,
    Math.min(heading.width * scale, Math.max(canvasPaintTokens.attachedMaxWidth, row.width))))
  const height = Math.max(row.height, heading.height * scale)
  return {
    ...row,
    x: Math.max(bounds.x, Math.min(row.x, bounds.x + bounds.width - width)),
    y: Math.max(bounds.y, Math.min(row.y, bounds.y + bounds.height - height)),
    width,
    height,
  }
}

/** Where a list opened in a row goes and how it fits the visible canvas. */
export interface CanvasListLayout extends CanvasSideLayout {
  /** The visible canvas width, at normal size. */
  readonly sideMaxWidth: number
  /** The rendered side height, used to keep its bottom fixed above the field. */
  readonly sideHeight: number
  readonly listPlace: 'below' | 'above'
  readonly listHeight: number
  /** The height the list may take before it scrolls, at normal size. */
  readonly listMaxHeight?: number
}

/**
 * Lays out a list opened in a row and the row's side part on the visible
 * canvas, which never moves for them. The list goes under the row, or over
 * it when the room under it is too short and the room over it is larger,
 * and takes the room there is. The side part stays beside the row, touching
 * it, as `canvasSideLayout` places it. Without room beside the row it sits
 * against the field on the side away from the list, or past the list when
 * that side has no room, never over it, inside the outline of the row and
 * list; it is never detached under or over the node.
 * The side part's top is measured from the top of
 * the row and list together, as the row field's frame places it.
 *
 * `row` and `bounds` are screen boxes; `list` and `side` are at normal size.
 */
export function canvasListLayout(
  row: CanvasBox,
  bounds: CanvasBox,
  list: number,
  side: CanvasSideSize,
  scale: number,
  edges?: { readonly left: boolean; readonly right: boolean },
  opening?: CanvasListLayout,
): CanvasListLayout {
  const zoom = Math.max(1, scale)
  const fieldHeight = row.height / zoom
  const roomBelow = Math.max(0, (bounds.y + bounds.height - row.y) / zoom - fieldHeight)
  const roomAbove = Math.max(0, (row.y - bounds.y) / zoom)
  if (opening !== undefined) {
    // Hold the side against the row, not a list whose contents can grow or
    // shrink. A list sharing its side uses only the gap left at opening.
    const sideHeight = Math.min(side.height, opening.sideMaxHeight ?? Infinity)
    const sideTop = opening.sideTop - (opening.listPlace === 'above' ? opening.listHeight : 0)
      + (opening.place.startsWith('above') ? opening.sideHeight - sideHeight : 0)
    const room = opening.listPlace === 'below' ? roomBelow : roomAbove
    const limit = opening.listPlace === 'below' && opening.place.startsWith('below')
      ? Math.min(room, Math.max(0, sideTop - fieldHeight))
      : opening.listPlace === 'above' && opening.place.startsWith('above')
        ? Math.min(room, Math.max(0, -sideTop - side.height)) : room
    const listHeight = Math.min(list, limit)
    return {
      ...opening,
      sideTop: sideTop + (opening.listPlace === 'above' ? listHeight : 0),
      sideHeight,
      listHeight,
      listMaxHeight: limit,
    }
  }
  const listPlace = list <= roomBelow || roomBelow >= roomAbove ? 'below' : 'above'
  const room = listPlace === 'below' ? roomBelow : roomAbove
  const listHeight = Math.min(list, room)
  const fits = list <= room ? {} : { listMaxHeight: room }
  // The side part's top is measured from the column of row and list.
  const offset = listPlace === 'above' ? listHeight : 0
  const beside = canvasSideLayout(row, bounds, side, scale, undefined, undefined, edges)
  if (beside.place === 'right' || beside.place === 'left')
    return { ...beside, sideTop: beside.sideTop + offset, sideHeight: Math.min(side.height, beside.sideMaxHeight ?? Infinity), sideMaxWidth: bounds.width / zoom, listPlace, listHeight, ...fits }
  // Under or over: the side part sits against the field, away from the list,
  // or past the list when that side has no room.
  if (listPlace === 'below' && side.height <= roomAbove)
    return { place: 'above-field', sideTop: -side.height, sideHeight: side.height, sideMaxHeight: roomAbove, sideMaxWidth: bounds.width / zoom, listPlace, listHeight, ...fits }
  const box = {
    x: row.x,
    y: row.y - offset * zoom,
    width: row.width,
    height: row.height + listHeight * zoom,
  }
  const around = canvasSideLayout(
    box,
    bounds,
    side,
    scale,
    undefined,
    undefined,
    edges,
  )
  return {
    ...around,
    sideHeight: Math.min(side.height, around.sideMaxHeight ?? Infinity),
    sideMaxWidth: bounds.width / zoom,
    listPlace,
    listHeight,
    ...fits,
  }
}

/**
 * A choice row opened on the canvas: the row's value area
 * becomes a filter and one list opens with it, at the row's width. A check
 * marks the stored entry and the grey highlight marks the candidate;
 * nothing here stores, the caller does on a pick. The list shows at most
 * eight entries and scrolls; when the canvas has less room, the entries
 * take what is left after the status line and the actions, and when even
 * one entry does not fit the whole list scrolls as one.
 */
export function CanvasRowList(
  props: {
    /** Width of the row in screen pixels. */
    rowWidth: number
    rowScale?: number
    place: CanvasSidePlace
    /** The side part's top, from the top of the row and list together, at normal size. */
    sideTop?: number
    sideMaxHeight?: number
    sideLeft?: number
    sideMaxWidth?: number
    sideFullWidth?: boolean
    side?: JSX.Element
    onSideSize?: (size: CanvasSideSize) => void
    ref?: (element: HTMLDivElement) => void
    look?: 'original' | 'flat-title'
    zoomed?: boolean
    label: string
    /** Small fixed choice lists have a heading without a filter. */
    filter?: boolean
    query: string
    onQuery: (text: string) => void
    onKeyDown?: (event: KeyboardEvent) => void
    inputRef?: (element: HTMLElement) => void
    inputLabel: string
    listLabel?: string
    savedLabel?: string
    earlierLabel?: (count: number) => string
    moreLabel?: (count: number) => string
    placeholder?: string
    options: readonly CanvasListOption[]
    multiple?: boolean
    /** Index of the candidate in `options`, when there is one. */
    highlight?: number
    onHighlight?: (index: number) => void
    onPick?: (index: number) => void
    /** Entries left out before and after `options` by a bounded window. */
    hiddenBefore?: number
    hiddenAfter?: number
    onPage?: (direction: -1 | 1) => void
    status?: CanvasListStatus
    /** What the list says when it has no entries and nothing is loading. */
    empty?: string
    actions?: readonly CanvasListAction[]
    /** The action the keyboard is on, by id; the list's own actions only. */
    focusedAction?: string
    listPlace?: 'below' | 'above'
    /** The list's height limit, from `canvasListLayout`. */
    listMaxHeight?: number
    /** The list's height without a limit, at normal size. */
    onListSize?: (height: number) => void
    /** Natural heading width (with room for the filter) and rendered row height. */
    onHeadingSize?: (size: CanvasSideSize) => void
    /** A store is in flight: nothing in the list can be pressed. */
    frozen?: boolean
  },
) {
  const listboxId = createUniqueId()
  const optionId = (index: number) => `${listboxId}-${index}`
  let input: HTMLElement | undefined
  let root: HTMLDivElement | undefined
  let heading!: HTMLSpanElement
  let body!: HTMLDivElement
  let status: HTMLElement | undefined
  let entries!: HTMLDivElement
  let actions: HTMLDivElement | undefined
  let reported = -1
  const pointer = createListPointer((index) => { if (props.frozen !== true) props.onHighlight?.(index) })
  const measure = () => {
    if (!body) return
    let width = Math.max(heading.offsetWidth, status?.scrollWidth ?? 0)
    if (props.filter === false) {
      for (const option of entries.querySelectorAll<HTMLElement>('[role="option"]')) {
        const label = option.querySelector<HTMLElement>('.dinkster-canvas-list-label')!
        const style = getComputedStyle(option)
        // Reserve the saved check for either choice, so choosing one never changes the width.
        width = Math.max(width, label.scrollWidth + parseFloat(style.paddingLeft) + parseFloat(style.paddingRight)
          + parseFloat(style.getPropertyValue('--dinkster-space-12')) + parseFloat(style.gap))
      }
    }
    props.onHeadingSize?.({ width, height: ((root?.firstElementChild as HTMLElement | undefined)?.offsetHeight ?? 0) * (props.rowScale ?? 1) })
    // Offsets and scrollHeight measure the contents without removing the
    // height limit, which would reset the keyboard's scroll position.
    const items = [...entries.children] as HTMLElement[]
    const cap = items.length > CANVAS_LIST_ROWS
      ? items[CANVAS_LIST_ROWS]!.offsetTop - items[0]!.offsetTop
      : entries.scrollHeight
    const fixed = (status?.offsetHeight ?? 0) + (actions?.offsetHeight ?? 0)
    const natural = fixed + Math.min(cap, entries.scrollHeight)
    if (natural !== reported) {
      reported = natural
      props.onListSize?.(natural)
    }
    const limit = props.listMaxHeight
    const first = items[0]?.offsetHeight ?? 0
    if (limit !== undefined && limit < natural && limit - fixed < first) {
      body.dataset['scroll'] = 'whole'
      entries.style.maxHeight = ''
      body.style.maxHeight = `${limit}px`
    } else {
      body.dataset['scroll'] = 'entries'
      body.style.maxHeight = ''
      entries.style.maxHeight = `${limit !== undefined && limit < natural ? limit - fixed : cap}px`
    }
  }
  createEffect(() => {
    void [props.options, props.status, props.actions, props.listMaxHeight, props.empty, props.hiddenBefore, props.hiddenAfter, props.label, props.rowWidth]
    queueMicrotask(measure)
  })
  onMount(() => {
    const observer = new ResizeObserver(measure)
    observer.observe(body)
    observer.observe(heading)
    if (root) observer.observe(root)
    onCleanup(() => observer.disconnect())
  })
  // The candidate stays in view as the keyboard moves it, without scrolling
  // anything outside the list.
  createEffect(() => {
    const index = props.highlight
    void props.options
    pointer.shouldReveal()
    queueMicrotask(() => {
      if (!pointer.shouldReveal()) return
      const scroller = body?.dataset['scroll'] === 'whole' ? body : entries
      const element = index === undefined ? undefined : document.getElementById(optionId(index))
      if (!scroller || !element) return
      // Offsets, not screen boxes: the list is scaled with the canvas zoomed in.
      let within = 0
      for (let at: HTMLElement | null = element; at && at !== scroller; at = at.offsetParent as HTMLElement | null)
        within += at.offsetTop
      if (within < scroller.scrollTop) scroller.scrollTop = within
      else if (within + element.offsetHeight > scroller.scrollTop + scroller.clientHeight)
        scroller.scrollTop = within + element.offsetHeight - scroller.clientHeight
    })
  })
  createEffect(() => {
    if (!input) return
    const index = props.highlight
    if (!pointer.visible() || index === undefined || props.options[index] === undefined) input.removeAttribute('aria-activedescendant')
    else input.setAttribute('aria-activedescendant', optionId(index))
  })
  const action = (item: CanvasListAction) => (
    <Show when={item.retry} fallback={
    <ProductButton
      density="panel"
      icon={item.icon}
      data-action={item.id}
      data-focused={props.focusedAction === item.id}
      disabled={props.frozen === true || item.disabled === true}
      tabindex="-1"
      onPointerDown={(event) => event.preventDefault()}
      onClick={() => item.onClick()}
    >
      {item.label}
    </ProductButton>
    }>
      <ProductRetryButton iconOnly pending={item.pending} disabled={props.frozen === true || item.disabled === true}
        data-action={item.id} data-focused={props.focusedAction === item.id} tabindex="-1"
        onPointerDown={(event) => event.preventDefault()} onClick={item.onClick} />
    </Show>
  )
  const page = (direction: -1 | 1, count: number) => (
    <button
      type="button"
      class="dinkster-canvas-list-page"
      tabindex="-1"
      disabled={props.frozen === true}
      onPointerDown={(event) => event.preventDefault()}
      onClick={() => props.onPage?.(direction)}
    >
      {direction < 0 ? props.earlierLabel?.(count) ?? `${count} earlier options` : props.moreLabel?.(count) ?? `${count} more options`}
    </button>
  )
  const statusLine = (current: CanvasListStatus, onTop: boolean) => (
    <p
      ref={(element) => { if (onTop) status = element }}
      class="dinkster-canvas-list-status"
      data-tone={current.tone}
      role="status"
    >
      <Show when={current.tone === 'busy'}>
        <span class="dinkster-spinner dinkster-canvas-list-spinner" aria-hidden="true" />
      </Show>
      <Show when={current.tone === 'warning' || current.tone === 'error'}>
        <CircleAlert class="dinkster-canvas-list-glyph" aria-hidden="true" />
      </Show>
      <span class="dinkster-canvas-list-status-text">{current.text}</span>
      <Show when={current.action}>{(item) => action(item())}</Show>
    </p>
  )
  // With options to show, the status sits on the footer line beside the
  // actions, so the options never move when a refresh starts, fails or
  // pauses; with none, it stands where the options would be.
  const statusBelow = (): boolean => props.status !== undefined && props.options.length > 0
  const listBody = (<>
    <div ref={(element) => (body = element)} class="dinkster-canvas-list" data-frozen={props.frozen === true} data-filter={props.filter !== false}
      on:wheel={{ handleEvent: pointer.wheel, capture: true }}
      onPointerLeave={pointer.leave}
      onPointerDown={pointer.wheel}
      onScroll={() => pointer.scroll(body)}>
      <span ref={heading} class="dinkster-canvas-list-heading-measure" aria-hidden="true"><span>{props.label}</span><Show when={props.filter !== false}><span>{props.placeholder ?? 'Filter options'}</span></Show></span>
      <Show when={!statusBelow() && props.status} keyed>{(current) => statusLine(current, true)}</Show>
      <div
        ref={(element) => (entries = element)}
        id={listboxId}
        class="dinkster-canvas-list-entries"
        onScroll={() => pointer.scroll(entries)}
        role="listbox"
        aria-label={props.listLabel ?? `${props.inputLabel} options`}
        aria-multiselectable={props.multiple || undefined}
      >
        <Show when={(props.hiddenBefore ?? 0) > 0}>{page(-1, props.hiddenBefore!)}</Show>
        <For each={props.options}>
          {(option, index) => (
            <div
              id={optionId(index())}
              class="dinkster-canvas-list-option"
              role="option"
              aria-selected={props.multiple ? option.saved === true : pointer.visible() && props.highlight === index()}
              aria-disabled={option.disabled === true}
              data-kind={option.kind ?? 'option'}
              data-active={pointer.visible() && props.highlight === index()}
              data-saved={option.saved === true}
              data-detail={option.detail !== undefined}
              onPointerDown={(event) => event.preventDefault()}
              onPointerMove={(event) => { if (props.frozen !== true && option.disabled !== true) pointer.move(event, index()) }}
              onClick={() => { if (props.frozen !== true && option.disabled !== true) props.onPick?.(index()) }}
            >
              <Show when={option.kind === 'back'}>
                <ChevronLeft class="dinkster-canvas-list-glyph" aria-hidden="true" />
              </Show>
              <span class="dinkster-canvas-list-copy">
                <span class="dinkster-canvas-list-label">{option.labelContent ?? option.label}<Show when={option.suffix}>{(suffix) => <span class="dinkster-canvas-list-detail"> {suffix()}</span>}</Show></span>
                <Show when={option.detail}>
                  <span class="dinkster-canvas-list-detail">{option.detail}</span>
                </Show>
              </span>
              <Show when={option.kind === 'folder'}>
                <ChevronRight class="dinkster-canvas-list-glyph" aria-hidden="true" />
              </Show>
              <Show when={option.saved === true}>
                <Check class="dinkster-canvas-list-check" aria-label={props.savedLabel ?? 'saved'} role="img" />
              </Show>
            </div>
          )}
        </For>
        <Show when={(props.hiddenAfter ?? 0) > 0}>{page(1, props.hiddenAfter!)}</Show>
        <Show when={props.options.length === 0 && props.empty !== undefined}>
          <p class="dinkster-canvas-list-empty">{props.empty}</p>
        </Show>
      </div>
      <ProductScrollbar target={() => entries} />
      <Show when={(props.actions?.length ?? 0) > 0 || statusBelow()}>
        <div ref={(element) => (actions = element)} class="dinkster-canvas-list-actions">
          <Show when={statusBelow() && props.status} keyed>{(current) => statusLine(current, false)}</Show>
          <For each={props.actions}>{(item) => action(item)}</For>
        </div>
      </Show>
    </div>
    <ProductScrollbar target={() => body} />
  </>) as JSX.Element
  if (props.filter === false) return <CanvasRowFrame
    rowWidth={props.rowWidth} place={props.place} panel={listBody}
    {...(props.rowScale === undefined ? {} : { rowScale: props.rowScale })}
    {...(props.look === undefined ? {} : { look: props.look })}
    {...(props.zoomed === undefined ? {} : { zoomed: props.zoomed })}
    {...(props.sideTop === undefined ? {} : { sideTop: props.sideTop })}
    {...(props.sideMaxHeight === undefined ? {} : { sideMaxHeight: props.sideMaxHeight })}
    {...(props.sideLeft === undefined ? {} : { sideLeft: props.sideLeft })}
    {...(props.sideMaxWidth === undefined ? {} : { sideMaxWidth: props.sideMaxWidth })}
    {...(props.side === undefined ? {} : { side: props.side })}
    {...(props.onSideSize === undefined ? {} : { onSideSize: props.onSideSize })}
    panelPlace={props.listPlace ?? 'below'}
    {...(props.listMaxHeight === undefined ? {} : { panelMaxHeight: props.listMaxHeight })}
    ref={(element) => { root = element; props.ref?.(element) }}>
    <span ref={(element) => { input = element; props.inputRef?.(element) }} class="dinkster-canvas-field-label"
      tabindex="0" role="combobox" aria-expanded="true" aria-controls={listboxId}
      aria-label={props.inputLabel} aria-readonly="true"
      onKeyDown={(event) => { pointer.keyboard(); props.onKeyDown?.(event) }}>{props.label}</span>
  </CanvasRowFrame>
  return (
    <CanvasRowField
      rowWidth={props.rowWidth}
      {...(props.rowScale === undefined ? {} : { rowScale: props.rowScale })}
      place={props.place}
      {...(props.sideTop === undefined ? {} : { sideTop: props.sideTop })}
      {...(props.sideMaxHeight === undefined ? {} : { sideMaxHeight: props.sideMaxHeight })}
      {...(props.sideLeft === undefined ? {} : { sideLeft: props.sideLeft })}
      {...(props.sideMaxWidth === undefined ? {} : { sideMaxWidth: props.sideMaxWidth })}
      {...(props.sideFullWidth === undefined ? {} : { sideFullWidth: props.sideFullWidth })}
      {...(props.side === undefined ? {} : { side: props.side })}
      {...(props.onSideSize === undefined ? {} : { onSideSize: props.onSideSize })}
      ref={(element) => { root = element; props.ref?.(element) }}
      {...(props.look === undefined ? {} : { look: props.look })}
      {...(props.zoomed === undefined ? {} : { zoomed: props.zoomed })}
      panel={listBody}
      wrapLabel
      panelPlace={props.listPlace ?? 'below'}
      {...(props.listMaxHeight === undefined ? {} : { panelMaxHeight: props.listMaxHeight })}
      label={props.label}
      value={props.query}
      onInput={(text) => props.onQuery(text)}
      onKeyDown={(event) => { pointer.keyboard(); props.onKeyDown?.(event) }}
      inputLabel={props.inputLabel}
      placeholder={props.placeholder ?? 'Filter options'}
      inputRef={(element) => {
        input = element
        // The filter controls the list: a combobox whose options are the entries.
        element.setAttribute('role', 'combobox')
        element.setAttribute('aria-expanded', 'true')
        element.setAttribute('aria-controls', listboxId)
        element.setAttribute('aria-autocomplete', 'list')
        props.inputRef?.(element)
      }}
    />
  )
}

/**
 * The side part's link the keyboard can reach from the list, such as the
 * default that stores the declared default.
 */
export function CanvasListSideLink(props: {
  children: JSX.Element
  focused?: boolean
  disabled?: boolean
  onClick: () => void
}) {
  return (
    <button
      type="button"
      class="dinkster-canvas-side-link"
      data-focused={props.focused === true}
      disabled={props.disabled === true}
      tabindex="-1"
      onPointerDown={(event) => event.preventDefault()}
      onClick={() => props.onClick()}
    >
      <span>{canvasSideText(props.children)}</span>
    </button>
  )
}

/**
 * The items of a list under its picture, each at its own shape, to jump to
 * one. The item shown is marked; a new inner list starts after a wider gap.
 */
export function CanvasItemStrip(props: {
  label: string
  items: readonly { readonly src?: string | undefined; readonly groupStart?: boolean | undefined }[]
  index: number
  itemLabel: (index: number) => string
  onPick: (index: number) => void
}) {
  let strip!: HTMLDivElement
  createEffect(() => {
    const current = strip.children[props.index] as HTMLElement | undefined
    current?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  })
  return <div ref={strip} class="dinkster-item-strip" role="group" aria-label={props.label}>
    <For each={props.items}>{(item, index) =>
      <button type="button" class="dinkster-item-strip-item" aria-label={props.itemLabel(index())}
        aria-current={index() === props.index ? 'true' : undefined} data-group-start={item.groupStart ? 'true' : undefined}
        onClick={() => props.onPick(index())}>
        <Show when={item.src} fallback={<span class="dinkster-item-strip-pending" />}>{(src) => <ProductImage place="viewer" src={src()} alt="" loading="eager" />}</Show>
      </button>
    }</For>
  </div>
}
