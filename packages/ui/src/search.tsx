import {
  For,
  Show,
  batch,
  children,
  createEffect,
  createMemo,
  createSelector,
  createSignal,
  createUniqueId,
  onCleanup,
  onMount,
  type JSX,
} from 'solid-js'
import { createStore, reconcile } from 'solid-js/store'
import { Icon as LucideBaseIcon, type IconNode, type LucideIcon } from 'lucide-solid'
import { SUBGRAPH_ICON } from '@dinkster/canvas'
import DraftingCompass from 'lucide-solid/icons/drafting-compass'
import ChevronRight from 'lucide-solid/icons/chevron-right'
import Search from 'lucide-solid/icons/search'
import X from 'lucide-solid/icons/x'
import { nodeSearchWordMatches, parseAssetTypeId, parseListTypeId, parseStreamTypeId } from '@dinkster/core'
import { ProductButton, ProductIcon, ProductSwitch } from './controls.js'
import { ProductShortcut } from './shortcut.js'
import { ProductContextMenu, type ProductMenuItem } from './menu.js'
import { scrollTabRow } from './tab-scroll.js'
import { visibleAnchor } from './anchor-visibility.js'
import { ProductScrollbar } from './scroll.js'
import { formatProductString, useProductStrings } from './strings.js'

/** A kind of result, shown as a named tab; Tab steps through them. */
export interface ProductSearchKind {
  readonly id: string
  readonly label: string
  /** How many results of this kind match; shown after the label once typed. */
  readonly count?: number
}

/** One line of the list. */
export interface ProductSearchRow {
  /** Unique across the whole list; names the row to the caller. */
  readonly key: string
  readonly title: string
  /** Near-miss node name words use the same mark as exact query letters. */
  readonly fuzzyTitle?: boolean
  readonly icon?: LucideIcon
  /**
   * `result` is a found thing; `more` opens the rest of its group; `folder`
   * opens a list of its own, such as a category, and shows its count.
   */
  readonly kind?: 'result' | 'more' | 'folder'
  /** Quieter words after the title on the same line, such as a setting's description. */
  readonly note?: string
  /** Where the thing lives, at the right. */
  readonly detail?: string
  /** A qualifier above the location, within the same fixed-height row. */
  readonly detailNote?: string
  readonly detailIcon?: LucideIcon
  /** Quiet result status before its location, such as wires a replacement loses. */
  readonly status?: string
  /** Keys shown as chips at the right, such as a command's shortcut. */
  readonly keys?: readonly string[]
  /** An editor for a result that can be changed without leaving the search. */
  readonly control?: JSX.Element
  readonly modified?: boolean
  readonly fullWidth?: boolean
  /** A switch at the right that changes the thing in place without choosing the row. */
  readonly toggle?: {
    readonly checked: boolean
    readonly label: string
    readonly onChange: (next: boolean) => void
  }
  /** Right-click actions, such as copying the canonical identifier. */
  readonly menu?: { readonly label: string; readonly items: readonly (ProductMenuItem | 'separator')[] }
  /** The count of a folder row. */
  readonly count?: number
}

export interface ProductSearchGroup {
  readonly key: string
  /** The quiet heading; a group without one runs straight on from the last. */
  readonly label?: string
  readonly count?: number
  readonly rows: readonly ProductSearchRow[]
  /** Quiet progress or failure feedback, alongside any kept rows. */
  readonly note?: JSX.Element
  readonly section?: {
    readonly expanded: boolean
    readonly label: string
    readonly onToggle: () => void
  }
}

/** A requirement before the query, such as the type a dropped wire carries. */
export interface ProductSearchChip {
  readonly label: string
  readonly name: string
  readonly direction?: 'takes' | 'gives'
  /** The wire's paint, supplied by the caller from its type palette. */
  readonly color?: string
  readonly slices?: readonly { color: string; startAngle: number; endAngle: number }[]
  readonly shape?: 'circle' | 'diamond'
  readonly removeLabel: string
  readonly onRemove: () => void
}

/** Plain words for a search type; canonical ids remain the filter values. */
export function productSearchTypeName(type: string, wrap: (kind: 'list' | 'file' | 'stream', type: string) => string): string {
  const list = parseListTypeId(type)
  if (list !== undefined) return wrap('list', productSearchTypeName(list, wrap))
  const asset = parseAssetTypeId(type)
  if (asset !== undefined) return wrap('file', productSearchTypeName(asset, wrap))
  const stream = parseStreamTypeId(type)
  if (stream !== undefined) return wrap('stream', productSearchTypeName(stream, wrap))
  return type
}

/** A type's list and file forms stay directly beneath it, including nested forms. */
export function productSearchTypeOptions(types: Iterable<string>, nameOf: (type: string) => string): string[] {
  const children = new Map<string, Set<string>>()
  const add = (type: string) => {
    const parent = parseListTypeId(type) ?? parseAssetTypeId(type) ?? parseStreamTypeId(type)
    if (parent !== undefined) add(parent)
    const group = children.get(parent ?? '') ?? new Set<string>()
    group.add(type)
    children.set(parent ?? '', group)
  }
  for (const type of types) add(type)
  const rank = (type: string) => parseListTypeId(type) !== undefined ? 0 : parseAssetTypeId(type) !== undefined ? 1 : 2
  const ordered: string[] = []
  const append = (parent: string) => {
    for (const type of [...(children.get(parent) ?? [])].sort((a, b) => rank(a) - rank(b) || nameOf(a).localeCompare(nameOf(b)))) {
      ordered.push(type)
      append(type)
    }
  }
  append('')
  return ordered
}

/** Inputs put the wire pin before the type word; outputs put it after. */
export function ProductSearchTypeLabel(props: {
  label: string | JSX.Element
  direction: 'takes' | 'gives'
  color?: string | undefined
  slices?: ProductSearchChip['slices']
  shape?: 'circle' | 'diamond' | undefined
  owner?: string | undefined
  pinAtEnd?: boolean
}) {
  const pinAtEnd = () => props.pinAtEnd ?? props.direction === 'gives'
  const dot = () => (
    <svg class="dinkster-search-chip-dot" data-shape={props.shape ?? 'circle'} viewBox="0 0 8 8" aria-hidden="true">
      <Show when={(props.slices?.length ?? 0) > 1} fallback={
        <circle cx="4" cy="4" r="4" fill={props.slices?.[0]?.color ?? props.color ?? 'currentColor'} />
      }>
        <For each={props.slices}>{({ color, startAngle, endAngle }) => {
          const point = (angle: number) => `${4 + 4 * Math.cos(angle)} ${4 + 4 * Math.sin(angle)}`
          return <path fill={color} d={`M4 4 L${point(startAngle)} A4 4 0 0 1 ${point(endAngle)} Z`} />
        }}</For>
      </Show>
    </svg>
  )
  return <span class="dinkster-search-type-label" data-pin-at-end={pinAtEnd() ? '' : undefined}>
    <Show when={!pinAtEnd()}>{dot()}</Show>
    <span>{props.label}</span>
    <Show when={props.owner}>{(owner) => <span class="dinkster-search-type-owner">{owner()}</span>}</Show>
    <Show when={pinAtEnd()}>{dot()}</Show>
  </span>
}

/** The keys of every row the keyboard can reach, in the order they are drawn. */
export function productSearchKeys(
  groups: readonly ProductSearchGroup[],
): readonly string[] {
  return groups.flatMap((group) => group.rows.map((row) => row.key))
}

/**
 * The row after (`step` 1) or before (`step` -1) `current`, wrapping at
 * both ends. Without a current row the first or last row is next.
 */
export function productSearchStep(
  keys: readonly string[],
  current: string | undefined,
  step: 1 | -1,
): string | undefined {
  if (keys.length === 0) return undefined
  const at = current === undefined ? -1 : keys.indexOf(current)
  if (at < 0) return step === 1 ? keys[0] : keys.at(-1)
  return keys[(at + step + keys.length) % keys.length]
}

/**
 * Where `query`'s words appear in `text`, as [start, end) ranges in order.
 * Exact words mark their typed letters; near misses optionally mark whole name words.
 */
export function productSearchMarks(
  text: string,
  query: string,
  fuzzy = false,
): readonly (readonly [number, number])[] {
  const lower = text.toLocaleLowerCase()
  const ranges: [number, number][] = []
  for (const word of query.toLocaleLowerCase().split(/\s+/u)) {
    if (word === '') continue
    if (fuzzy && !lower.includes(word)) {
      ranges.push(...nodeSearchWordMatches(text, word).map(([start, end]): [number, number] => [start, end]))
      continue
    }
    let from = 0
    for (;;) {
      const start = lower.indexOf(word, from)
      if (start < 0) break
      const end = start + word.length
      if (ranges.every(([a, b]) => end <= a || start >= b)) {
        ranges.push([start, end])
        break
      }
      from = start + 1
    }
  }
  ranges.sort((a, b) => a[0] - b[0])
  if (!fuzzy) return ranges
  const merged: [number, number][] = []
  for (const [start, end] of ranges) {
    const last = merged.at(-1)
    if (last !== undefined && start <= last[1]) last[1] = Math.max(last[1], end)
    else merged.push([start, end])
  }
  return merged
}

export function ProductSearchText(props: { text: string; query: string; fuzzy?: boolean | undefined }) {
  const parts = () => {
    const out: { text: string; marked: boolean }[] = []
    let at = 0
    for (const [start, end] of productSearchMarks(props.text, props.query, props.fuzzy)) {
      if (start > at) out.push({ text: props.text.slice(at, start), marked: false })
      out.push({ text: props.text.slice(start, end), marked: true })
      at = end
    }
    if (at < props.text.length) out.push({ text: props.text.slice(at), marked: false })
    return out
  }
  return (
    <For each={parts()}>
      {(part) =>
        part.marked ? (
          <mark class="dinkster-search-match">{part.text}</mark>
        ) : (
          part.text
        )
      }
    </For>
  )
}

/** The icon that marks a blueprint wherever one is listed; the one place to change it. */
export const BlueprintIcon: LucideIcon = DraftingCompass
export const SubgraphIcon: LucideIcon = (props) => <LucideBaseIcon {...props} iconNode={SUBGRAPH_ICON as IconNode} />

/** The floating preview's width: as wide as the window allows between these. */
const FLOATING_WIDEST = 320
const FLOATING_NARROWEST = 240
const FLOATING_EDGE_GAP = 8

/**
 * The one search surface: the field, kinds as named tabs, groups of
 * one-line rows, and a preview of the current row beside
 * the list or floating to its right. It owns keyboard movement only: the
 * caller owns the rows, their order, what the current row is and what
 * choosing a row does, so every search in the product reads the same.
 *
 * Up and Down move the current row through every group, wrapping; Enter
 * chooses it; Tab and Shift+Tab step through the kinds; Escape asks the
 * caller to close.
 */
export function ProductSearch(props: {
  /** Names the field and the list for assistive technology. */
  label: string
  query: string
  onQuery: (text: string) => void
  placeholder?: string
  chips?: readonly ProductSearchChip[]
  kinds?: readonly ProductSearchKind[]
  kind?: string
  onKind?: (id: string) => void
  /** Controls at the right of the kinds, such as type filters. */
  filters?: JSX.Element
  groups: readonly ProductSearchGroup[]
  /** False keeps the field while collapsing its results; omitted callers stay expanded. */
  resultsVisible?: boolean
  /** The current row's key; the first row when absent or not listed. */
  current?: string
  onCurrent: (key: string) => void
  onActivate: (key: string) => void
  onClose?: () => void
  /** Words to mark in titles; the query when absent. */
  markQuery?: string
  /** Recovery for the whole catalog, above any usable rows. Suppresses no-match copy. */
  notice?: JSX.Element
  /** Shown in the list's place while it has no rows. */
  empty?: { title: string; detail?: string }
  /** The current row's preview; nothing is drawn without it. */
  preview?: JSX.Element
  /** Beside the list inside the surface, or floating to its right. */
  previewPlace?: 'beside' | 'floating'
  /** What the live region says; a count and the current row when absent. */
  status?: string
  autofocus?: boolean
  inputRef?: (element: HTMLInputElement) => void
  testId?: string
}) {
  const strings = useProductStrings()
  // Resolve JSX under the component owner before keyboard handlers read it.
  const noticeContent = children(() => props.notice)
  const [groups, setGroups] = createStore<ProductSearchGroup[]>([])
  // Provider completions must not detach a result between pointer down and click.
  createEffect(() => setGroups(reconcile([...props.groups], { key: 'key' })))
  // A provider refresh must also keep the focused tab mounted.
  const [kindTabs, setKindTabs] = createStore<ProductSearchKind[]>([])
  createEffect(() => setKindTabs(reconcile([...(props.kinds ?? [])], { key: 'id' })))
  const id = createUniqueId()
  const listId = `${id}-list`
  const optionId = (key: string) =>
    `${id}-option-${encodeURIComponent(key).replace(/%/gu, '_')}`
  let input!: HTMLInputElement
  let root!: HTMLDivElement
  let list!: HTMLDivElement
  let tabs!: HTMLDivElement
  let resultsPanel!: HTMLDivElement
  let preview!: HTMLElement
  let floating: HTMLElement | undefined
  const windows = new Set<{ update: () => void; reveal: (key: string) => void }>()
  const keys = createMemo(() => props.resultsVisible === false ? [] : productSearchKeys(props.groups))
  const rows = createMemo(() => props.groups.flatMap((group) => group.rows))
  const current = createMemo(() => {
    const all = keys()
    return props.current !== undefined && all.includes(props.current)
      ? props.current
      : all[0]
  })
  const isCurrent = createSelector(current)
  const currentRow = () => rows().find((row) => row.key === current())
  const status = () => {
    if (props.resultsVisible === false) return ''
    if (props.status !== undefined) return props.status
    const row = currentRow()
    const count = rows().filter((item) => (item.kind ?? 'result') === 'result').length
    return row === undefined
      ? noticeContent() === undefined ? props.empty?.title ?? '' : ''
      : formatProductString(strings.searchResults, { count, title: row.title })
  }
  const stepKind = (step: 1 | -1): boolean => {
    const kinds = props.kinds ?? []
    if (kinds.length < 2) return false
    const at = Math.max(0, kinds.findIndex((kind) => kind.id === props.kind))
    props.onKind?.(kinds[(at + step + kinds.length) % kinds.length]!.id)
    return true
  }
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.isComposing) return
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      const next = productSearchStep(
        keys(),
        current(),
        event.key === 'ArrowDown' ? 1 : -1,
      )
      if (next !== undefined) props.onCurrent(next)
    } else if (event.key === 'Enter') {
      event.preventDefault()
      const key = current()
      if (key !== undefined) props.onActivate(key)
    } else if (event.key === 'Tab' && !event.altKey && !event.ctrlKey && !event.metaKey) {
      if (noticeContent() === undefined && stepKind(event.shiftKey ? -1 : 1)) event.preventDefault()
    } else if (event.key === 'Escape' && props.onClose !== undefined) {
      event.preventDefault()
      event.stopPropagation()
      props.onClose()
    } else if (
      event.key === 'Backspace' &&
      props.query === '' &&
      (props.chips?.length ?? 0) > 0
    ) {
      event.preventDefault()
      props.chips!.at(-1)!.onRemove()
    }
  }
  createEffect(() => {
    const key = current()
    if (key === undefined) return
    queueMicrotask(() => {
      for (const window of windows) window.reveal(key)
      const row = list?.querySelector<HTMLElement>(`#${CSS.escape(optionId(key))}`)
      if (row === undefined || row === null) return
      // Reveal results without scrolling the host and dismissing its menus.
      // The results around the list also scroll when a notice crowds it.
      const section = row.closest<HTMLElement>('.dinkster-search-section-rows')
      for (const scroller of [...(section ? [section] : []), list, list.parentElement!]) {
        const bounds = row.getBoundingClientRect()
        const top = scroller.getBoundingClientRect().top + scroller.clientTop
        const bottom = top + scroller.clientHeight
        if (bounds.top < top) scroller.scrollTop += bounds.top - top
        else if (bounds.bottom > bottom) scroller.scrollTop += bounds.bottom - bottom
      }
    })
  })
  /**
   * Stay level with the results while the preview fits. Height can move it
   * up or shrink its drawing, but an offscreen current row has no preview.
   */
  const placeFloating = () => {
    const panel = floating
    if (panel === undefined || list === undefined) return
    const key = current()
    const row = key === undefined ? null : list.querySelector<HTMLElement>(`#${CSS.escape(optionId(key))}`)
    const box = root.getBoundingClientRect()
    const results = list.querySelector<HTMLElement>('.dinkster-search-group') ?? list
    const gap = parseFloat(getComputedStyle(panel).left) - box.width
    const room = document.documentElement.clientWidth - FLOATING_EDGE_GAP - (box.right + gap)
    panel.style.width = `${Math.min(FLOATING_WIDEST, Math.max(FLOATING_NARROWEST, room))}px`
    panel.dataset['fits'] = String(room >= FLOATING_NARROWEST && row !== null && visibleAnchor(row) !== undefined)
    const topEdge = Math.max(FLOATING_EDGE_GAP, box.top)
    const height = document.documentElement.clientHeight - FLOATING_EDGE_GAP - topEdge
    const drawing = panel.querySelector<HTMLElement>('.dinkster-search-node-drawing')
    if (drawing !== null) {
      const words = panel.getBoundingClientRect().height - drawing.getBoundingClientRect().height
      drawing.style.maxHeight = `${Math.max(1, Math.floor(height - words))}px`
    }
    const top = Math.max(topEdge, Math.min(
      Math.max(list.getBoundingClientRect().top, results.getBoundingClientRect().top),
      document.documentElement.clientHeight - FLOATING_EDGE_GAP - panel.getBoundingClientRect().height,
    ))
    panel.style.top = `${top - box.top}px`
  }
  createEffect(() => {
    current()
    props.groups
    props.preview
    queueMicrotask(placeFloating)
  })
  let floatingObserver: ResizeObserver | undefined
  onMount(() => {
    if (props.autofocus) queueMicrotask(() => input.focus())
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(placeFloating)
    floatingObserver = observer
    observer.observe(root)
    if (floating !== undefined) observer.observe(floating)
    window.addEventListener('resize', placeFloating)
    window.addEventListener('scroll', placeFloating, true)
    onCleanup(() => {
      observer.disconnect()
      window.removeEventListener('resize', placeFloating)
      window.removeEventListener('scroll', placeFloating, true)
    })
  })
  const Row = (rowProps: { row: ProductSearchRow; position?: number; size?: number }) => {
    const row = rowProps.row
    const kind = () => row.kind ?? 'result'
    const selected = () => isCurrent(row.key)
    const content = (
      <div
        id={optionId(row.key)}
        class="dinkster-list-row dinkster-search-row"
        role="option"
        aria-selected={selected()}
        aria-posinset={rowProps.position}
        aria-setsize={rowProps.size}
        data-kind={kind()}
        data-key={row.key}
        data-modified={row.modified}
        data-full-width={row.fullWidth}
        onPointerDown={(event) => event.preventDefault()}
        onPointerMove={() => props.onCurrent(row.key)}
        onClick={() => props.onActivate(row.key)}
      >
        <Show when={row.icon} fallback={<span class="dinkster-search-row-icon" />}>
          {(icon) => (
            <span class="dinkster-search-row-icon" aria-hidden="true">
              <ProductIcon icon={icon()} />
            </span>
          )}
        </Show>
        <div class="dinkster-search-row-content">
          <span class="dinkster-search-row-title">
            <Show when={kind() === 'result'} fallback={row.title}>
              <ProductSearchText text={row.title} query={props.markQuery ?? props.query} fuzzy={row.fuzzyTitle} />
            </Show>
            <Show when={row.note}>
              {(note) => (
                <span class="dinkster-search-row-note">
                  {' '}
                  <ProductSearchText text={note()} query={props.markQuery ?? props.query} />
                </span>
              )}
            </Show>
          </span>
          <div class="dinkster-search-row-end">
            <Show when={row.status}>{(status) => <span class="dinkster-search-row-status">{status()}</span>}</Show>
            <Show when={row.detail}>
              {(detail) => (
                <span class="dinkster-search-row-detail">
                  <Show when={row.detailIcon}>{(icon) => <ProductIcon icon={icon()} />}</Show>
                  <Show when={row.detailNote}>{(note) => <span class="dinkster-search-row-detail-note">{note()}</span>}</Show>
                  <span>
                    <ProductSearchText text={detail()} query={props.markQuery ?? props.query} />
                  </span>
                </span>
              )}
            </Show>
            <Show when={row.keys}>
              {(chips) => (
                <span class="dinkster-search-row-keys">
                  <ProductShortcut keys={chips()} />
                </span>
              )}
            </Show>
            <Show when={row.toggle}>
              {(toggle) => <ProductSwitch checked={toggle().checked} label={toggle().label} onChange={toggle().onChange} />}
            </Show>
            <Show when={row.control}>
              <div
                class="dinkster-search-row-control"
                onPointerDown={(event) => {
                  if (event.button === 2) event.preventDefault()
                  event.stopPropagation()
                }}
                onClick={(event) => event.stopPropagation()}
              >
                {row.control}
              </div>
            </Show>
            <Show when={kind() === 'folder'}>
              <Show when={row.count !== undefined}>
                <span class="dinkster-search-row-detail">{row.count}</span>
              </Show>
              <span class="dinkster-search-row-icon" aria-hidden="true">
                <ProductIcon icon={ChevronRight} />
              </span>
            </Show>
          </div>
        </div>
      </div>
    )
    return <Show when={row.menu} fallback={content}>{(menu) => <ProductContextMenu label={menu().label} items={menu().items}>{content}</ProductContextMenu>}</Show>
  }
  const WindowedRows = (groupProps: { rows: readonly ProductSearchRow[]; scroller: () => HTMLElement }) => {
    const all = groupProps.rows
    const viewport = () => groupProps.scroller()
    let body!: HTMLDivElement
    let before!: HTMLDivElement
    let after!: HTMLDivElement
    let stride = 0
    let gap = 0
    const [start, setStart] = createSignal(0)
    const [end, setEnd] = createSignal(24)
    const [spacing, setSpacing] = createSignal(0)
    createEffect(() => {
      before.style.height = `${Math.max(0, start() * spacing() - gap)}px`
      after.style.height = `${Math.max(0, (all.length - end()) * spacing() - gap)}px`
    })
    const offset = () => body.getBoundingClientRect().top - viewport().getBoundingClientRect().top + viewport().scrollTop - viewport().clientTop
    const update = () => {
      const row = body.querySelector<HTMLElement>('[role="option"]')
      if (row === null) return
      gap = parseFloat(getComputedStyle(body).rowGap) || 0
      stride = row.getBoundingClientRect().height + gap
      if (stride <= 0) return
      const first = Math.max(0, Math.min(all.length - 1, Math.floor((viewport().scrollTop - offset()) / stride) - 3))
      batch(() => {
        setSpacing(stride)
        setEnd(Math.min(all.length, first + Math.ceil(viewport().clientHeight / stride) + 7))
        setStart(first)
      })
    }
    createEffect(() => { if (all.length > 0) update() })
    const window = {
      update,
      reveal: (key: string) => {
        const index = all.findIndex((row) => row.key === key)
        if (index < 0 || stride <= 0) return
        const top = offset() + index * stride
        if (top < viewport().scrollTop) viewport().scrollTop = top
        else if (top + stride - gap > viewport().scrollTop + viewport().clientHeight) viewport().scrollTop = top + stride - gap - viewport().clientHeight
        update()
      },
    }
    onMount(() => {
      windows.add(window)
      update()
      const observer = new ResizeObserver(() => {
        const key = current()
        if (key === undefined) update()
        else window.reveal(key)
      })
      observer.observe(viewport())
      onCleanup(() => { windows.delete(window); observer.disconnect() })
    })
    return <div ref={body} class="dinkster-search-group">
      <div ref={before} hidden={start() === 0} aria-hidden="true" />
      <For each={all.slice(start(), end())}>{(row, index) => <Row row={row} position={start() + index() + 1} size={all.length} />}</For>
      <div ref={after} hidden={end() === all.length} aria-hidden="true" />
    </div>
  }
  const GroupRows = (groupProps: { rows: readonly ProductSearchRow[]; scroller: () => HTMLElement }) => (
    // Editors and result statuses may wrap; only uniform one-line lists window.
    <Show when={groupProps.rows.length > 20 && !groupProps.rows.some((row) => row.control !== undefined || row.fullWidth || row.status !== undefined)}
      fallback={<For each={groupProps.rows}>{(row) => <Row row={row} />}</For>}>
      <WindowedRows rows={groupProps.rows} scroller={groupProps.scroller} />
    </Show>
  )
  return (
    <div
      ref={root}
      class="dinkster-search"
      data-preview={props.preview === undefined ? undefined : (props.previewPlace ?? 'beside')}
      data-testid={props.testId}
    >
      <div class="dinkster-search-panel">
        <div class="dinkster-search-field">
          <ProductIcon icon={Search} />
          <For each={props.chips}>
            {(chip) => (
              <span class="dinkster-search-chip" role="group" aria-label={chip.name} data-tooltip-label={chip.name}>
                <Show when={chip.direction} fallback={<span>{chip.label}</span>}>
                  {(direction) => <ProductSearchTypeLabel label={chip.label} direction={direction()} color={chip.color} slices={chip.slices} shape={chip.shape} />}
                </Show>
                <button
                  type="button"
                  class="dinkster-search-chip-remove"
                  aria-label={chip.removeLabel}
                  onPointerDown={(event) => event.preventDefault()}
                  onClick={() => {
                    chip.onRemove()
                    input.focus()
                  }}
                >
                  <ProductIcon icon={X} />
                </button>
              </span>
            )}
          </For>
          <input
            ref={(element) => {
              input = element
              props.inputRef?.(element)
            }}
            class="dinkster-search-input"
            type="search"
            role="combobox"
            aria-label={props.label}
            aria-autocomplete="list"
            aria-expanded={props.resultsVisible !== false}
            aria-controls={props.resultsVisible === false ? undefined : listId}
            aria-activedescendant={
              current() === undefined ? undefined : optionId(current()!)
            }
            autocomplete="off"
            spellcheck={false}
            placeholder={props.placeholder}
            value={props.query}
            onInput={(event) => props.onQuery(event.currentTarget.value)}
            onKeyDown={onKeyDown}
          />
        </div>
        <Show when={props.resultsVisible !== false}>
        <Show when={(props.kinds?.length ?? 0) > 0 || props.filters !== undefined}>
          <div class="dinkster-search-kinds">
            <div ref={tabs} role="tablist" aria-label={props.label} class="dinkster-search-tabs" on:wheel={scrollTabRow}>
              <For each={kindTabs}>
                {(kind, index) => (
                  <button
                    type="button"
                    role="tab"
                    class="dinkster-search-tab"
                    aria-selected={kind.id === props.kind}
                    aria-controls={listId}
                    tabindex={kind.id === (props.kind ?? props.kinds?.[0]?.id) ? 0 : -1}
                    data-kind={kind.id}
                    onPointerDown={(event) => event.preventDefault()}
                    onClick={() => props.onKind?.(kind.id)}
                    onKeyDown={(event) => {
                      if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return
                      event.preventDefault()
                      const kinds = props.kinds!
                      const next = event.key === 'Home' ? 0 : event.key === 'End' ? kinds.length - 1
                        : (index() + (event.key === 'ArrowRight' ? 1 : -1) + kinds.length) % kinds.length
                      props.onKind?.(kinds[next]!.id)
                      queueMicrotask(() => root.querySelectorAll<HTMLButtonElement>('[role="tab"]')[next]?.focus())
                    }}
                  >
                    {kind.label}
                    <Show when={kind.count !== undefined}>
                      {' '}
                      <span class="dinkster-search-tab-count">{kind.count}</span>
                    </Show>
                  </button>
                )}
              </For>
            </div>
            <ProductScrollbar target={() => tabs} />
            <Show when={props.filters}>
              <div class="dinkster-search-filters">{props.filters}</div>
            </Show>
          </div>
        </Show>
        <div class="dinkster-search-body">
          <div ref={resultsPanel} class="dinkster-search-results">
          <Show when={noticeContent()}>{(notice) => <div class="dinkster-search-notice">{notice()}</div>}</Show>
          <div
            ref={list}
            id={listId}
            class="dinkster-search-list"
            role="listbox"
            aria-label={props.label}
            onScroll={() => {
              for (const window of windows) window.update()
              queueMicrotask(placeFloating)
            }}
          >
            <For each={groups.filter((group) => group.rows.length > 0 || group.note !== undefined)}>
              {(group) => {
                const heading = `${id}-group-${encodeURIComponent(group.key).replace(/%/gu, '_')}`
                let section!: HTMLDivElement
                return (
                  <div
                    class="dinkster-search-group"
                    data-group={group.key}
                    role="group"
                    aria-labelledby={group.label === undefined || group.rows.length === 0 ? undefined : heading}
                  >
                    <Show when={group.rows.length > 0 ? group.label : undefined}>
                      {(label) => (
                        <div class="dinkster-search-group-heading" id={heading}>
                          <span>{label()}</span>
                          <Show when={group.count !== undefined}>
                            <span>{group.count}</span>
                          </Show>
                          <Show when={group.section && group.rows.length > 4}>
                            <ProductButton data-search-show-all density="panel" fill="quiet" onPointerDown={(event) => event.preventDefault()}
                              onClick={() => group.section?.onToggle()}>{group.section?.label}</ProductButton>
                          </Show>
                        </div>
                      )}
                    </Show>
                    <Show when={group.note}>
                      {(note) => <div class="dinkster-search-note">{note()}</div>}
                    </Show>
                    <div ref={section} class="dinkster-search-section-rows" data-bounded={group.section && !group.section.expanded ? '' : undefined}
                      onScroll={() => { for (const window of windows) window.update(); queueMicrotask(placeFloating) }}>
                      <GroupRows rows={group.rows} scroller={() => group.section && !group.section.expanded ? section : list} />
                    </div>
                    <ProductScrollbar target={() => section} />
                  </div>
                )
              }}
            </For>
          </div>
          <ProductScrollbar target={() => list} />
          <Show when={keys().length === 0 && noticeContent() === undefined && props.empty}>
            {(empty) => (
              <div class="dinkster-search-empty">
                <p class="dinkster-search-empty-title">{empty().title}</p>
                <Show when={empty().detail}>
                  {(detail) => <p class="dinkster-search-note">{detail()}</p>}
                </Show>
              </div>
            )}
          </Show>
          </div>
          <ProductScrollbar target={() => resultsPanel} />
          <Show when={props.preview !== undefined && props.previewPlace !== 'floating'}>
            <aside ref={preview} class="dinkster-search-preview" data-testid="search-preview">
              {props.preview}
            </aside>
            <ProductScrollbar target={() => preview} />
          </Show>
        </div>
        </Show>
      </div>
      <Show when={props.resultsVisible !== false && props.preview !== undefined && props.previewPlace === 'floating'}>
        <aside
          ref={(element) => {
            floating = element
            floatingObserver?.observe(element)
            onCleanup(() => {
              floatingObserver?.unobserve(element)
              if (floating === element) floating = undefined
            })
            queueMicrotask(placeFloating)
          }}
          class="dinkster-search-preview"
          data-place="floating"
          data-testid="search-preview"
        >
          {props.preview}
          <ProductScrollbar target={() => floating} />
        </aside>
      </Show>
      <div class="dinkster-search-status" role="status" aria-live="polite" aria-atomic="true">
        {status()}
      </div>
    </div>
  )
}

/**
 * The preview of a node or blueprint: the node drawn, its name, what it
 * does and where it lives. The drawing is the caller's, so the product can
 * paint it with the node renderer.
 */
export function ProductSearchNodePreview(props: {
  drawing?: JSX.Element
  title: string
  description?: string
  place?: string
  /** Quiet marks after the place, such as "Not installed" or "Deprecated". */
  flags?: readonly string[]
  losses?: {
    readonly label: string
    readonly wires: readonly {
      readonly label: string
      readonly color?: string
      readonly shape?: 'circle' | 'diamond'
    }[]
    readonly rows?: readonly string[]
    readonly moreLabel: (count: number) => string
    readonly wireCountLabel: (count: number) => string
  }
}) {
  const lines = () => {
    const wires = new Map<string, { wire: NonNullable<typeof props.losses>['wires'][number]; count: number }>()
    for (const wire of props.losses?.wires ?? []) {
      const key = JSON.stringify([wire.label, wire.color, wire.shape ?? 'circle'])
      const line = wires.get(key)
      if (line === undefined) wires.set(key, { wire, count: 1 })
      else line.count++
    }
    return [
      ...[...wires.values()].map(({ wire, count }) => ({ kind: 'wire' as const, wire, count })),
      ...(props.losses?.rows ?? []).map((label) => ({ kind: 'row' as const, label })),
    ]
  }
  return (
    <div class="dinkster-search-node">
      <Show when={props.drawing}>
        <div class="dinkster-search-node-drawing">{props.drawing}</div>
      </Show>
      <h2 class="dinkster-search-node-title">{props.title}</h2>
      <Show when={props.description}>
        {(description) => <p class="dinkster-search-node-description">{description()}</p>}
      </Show>
      <Show when={props.place !== undefined || (props.flags?.length ?? 0) > 0}>
        <p class="dinkster-search-node-place">
          {props.place}
          <For each={props.flags ?? []}>
            {(flag) => <span class="dinkster-search-node-flag">{flag}</span>}
          </For>
        </p>
      </Show>
      <Show when={props.losses !== undefined && lines().length > 0 ? props.losses : undefined}>
        {(losses) => <div class="dinkster-search-node-losses" data-has-wires={losses().wires.length > 0}>
          <p class="dinkster-search-node-loss-heading">{losses().label}</p>
          <For each={lines().length > 4 ? lines().slice(0, 3) : lines()}>
            {(line) => <p class="dinkster-search-node-loss-wire" data-kind={line.kind}>{line.kind === 'row' ? line.label : <ProductSearchTypeLabel
              label={<>{line.wire.label}<Show when={line.count > 1}><span class="dinkster-search-node-loss-count">{', '}{losses().wireCountLabel(line.count)}</span></Show></>}
              direction="takes" color={line.wire.color} shape={line.wire.shape} />}</p>}
          </For>
          <Show when={lines().length > 4}>
            <p class="dinkster-search-node-loss-more">{losses().moreLabel(lines().length - 3)}</p>
          </Show>
        </div>}
      </Show>
    </div>
  )
}
