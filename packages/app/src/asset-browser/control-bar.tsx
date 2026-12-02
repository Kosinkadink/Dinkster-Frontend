/**
 * The assets control bar, shared by every assets surface. Row one is the
 * search field (the collection's own) and AssetOptionsMenu; row two is
 * AssetPlaceMenu at the left and AssetViewSwitch at the right.
 */

import { createEffect, createSignal, For, onCleanup, onMount, Show } from 'solid-js'
import type { LucideIcon } from 'lucide-solid'
import { ProductMenu, ProductSegmented, type ProductMenuItem } from '@dinkster/ui'
import Check from 'lucide-solid/icons/check'
import ChevronDown from 'lucide-solid/icons/chevron-down'
import ChevronRight from 'lucide-solid/icons/chevron-right'
import Cloud from 'lucide-solid/icons/cloud'
import Folder from 'lucide-solid/icons/folder'
import FolderOpen from 'lucide-solid/icons/folder-open'
import Grid2X2 from 'lucide-solid/icons/grid-2x2'
import LayoutGrid from 'lucide-solid/icons/layout-grid'
import List from 'lucide-solid/icons/list'
import SlidersHorizontal from 'lucide-solid/icons/sliders-horizontal'
import type { CollectionPageRequest } from '@dinkster/core'
import { safeLocalStorage, type CollectionViewMode } from '../collections.js'
import { Icon } from '../Icon.js'
import { ProductButton } from '../ProductControls.js'
import { useAppMessage } from '../locale.js'

export type AssetSort = NonNullable<CollectionPageRequest['sort']>
export const ASSET_SORTS: readonly AssetSort[] = ['newest', 'name', 'path']

const SORT_KEY = 'dinkster.assetsPanel.sort.v1'
function storedSort(): AssetSort {
  try {
    const value = safeLocalStorage()?.getItem(SORT_KEY)
    return ASSET_SORTS.find((sort) => sort === value) ?? 'newest'
  } catch {
    return 'newest'
  }
}
const [sortSignal, setSortSignal] = createSignal<AssetSort>(storedSort())
/** The order chosen in the Assets panel, newest first until it is changed there. Every assets surface follows it. */
export const assetSort = sortSignal
/** Sets and stores the order; only the Assets panel's options menu changes it. */
export function setAssetSort(sort: AssetSort): void {
  setSortSignal(sort)
  try { safeLocalStorage()?.setItem(SORT_KEY, sort) } catch { /* An unavailable store keeps the order for this session. */ }
}

/** Stored place names read as words; a name the person gave is shown as given. */
const PLACE_WORDS: Readonly<Record<string, string>> = { output: 'assets.place.outputs', input: 'assets.place.inputs', imports: 'assets.place.imports', models: 'assets.place.models' }
/** "Outputs" for the stored name `output`, and so on. */
export function assetPlaceLabel(id: string, message: (key: string) => string): string {
  const word = PLACE_WORDS[id]
  return word !== undefined ? message(word) : id
}

/**
 * The one options button: the sort order and, where a place has folders,
 * "Include subfolders", then any `more` choices after a line.
 */
export function AssetOptionsMenu(props: {
  readonly sort: AssetSort
  readonly onSort: (sort: AssetSort) => void
  /** Absent hides the choice, as for "All", which always includes every folder. */
  readonly subfolders?: boolean | undefined
  readonly onSubfolders?: (include: boolean) => void
  readonly more?: readonly ProductMenuItem[]
}) {
  const message = useAppMessage()
  return <ProductMenu label={message('assets.options')} icon={SlidersHorizontal} iconOnly align="end" items={[
    ...ASSET_SORTS.map((sort) => ({ label: message(`assets.order.${sort}`), checked: props.sort === sort, onSelect: () => props.onSort(sort) })),
    ...(props.subfolders === undefined ? [] : ['separator' as const, {
      label: message('assets.subfolders.include'), checked: props.subfolders, onSelect: () => props.onSubfolders?.(!props.subfolders),
    }]),
    ...(props.more?.length ? ['separator' as const, ...props.more] : []),
  ]} />
}

/** List / Grid, each half with its icon and its word; `iconOnly` keeps the words as names and tooltips. */
export function AssetViewSwitch(props: { readonly mode: CollectionViewMode; readonly onMode: (mode: CollectionViewMode) => void; readonly iconOnly?: boolean }) {
  const message = useAppMessage()
  return <div class="asset-view-switch">
    <ProductSegmented label={message('assets.view.label')} value={props.mode} iconOnly={props.iconOnly} onChange={(value) => props.onMode(value as CollectionViewMode)}
      options={[{ value: 'list', label: message('assets.view.list'), icon: List }, { value: 'grid', label: message('assets.view.grid'), icon: Grid2X2 }]} />
  </div>
}

export interface AssetPlace {
  readonly id: string
  readonly label: string
  /** A place that is not on this machine, drawn with a cloud. */
  readonly remote?: boolean
}

/**
 * The open place as words, "Outputs > portraits". Each word but the last
 * opens its folder: the place's word its top, a folder's word that folder.
 * A path too long for the space folds: the folders between become one "..."
 * word that goes up one folder, and when the place's word still does not fit
 * whole it joins the "..." too. Only the open folder is ever cut.
 * The arrow after them opens the place menu: "All" first, then every place
 * with the open one checked, then Storage. Choosing the open place again
 * returns to its top folder.
 */
export function AssetPlaceMenu(props: {
  readonly places: readonly AssetPlace[]
  /** The id of "All", listed first with its own icon. */
  readonly allId: string
  /** The icon of "All"; a grid unless given. */
  readonly allIcon?: LucideIcon
  readonly selectedId: string
  /** The open folder inside the place, '/' between its names; '' at the top. */
  readonly folder: string
  readonly onSelect: (id: string) => void
  /** Opens a folder of the open place by its path; '' is the top. */
  readonly onFolder: (path: string) => void
  readonly onStorage?: (() => void) | undefined
  /** false leaves out the open place's icon before its words. */
  readonly placeIcon?: boolean
}) {
  const message = useAppMessage()
  const current = () => props.places.find((place) => place.id === props.selectedId)
  const icon = (place: AssetPlace) => place.id === props.allId ? props.allIcon ?? LayoutGrid : place.remote === true ? Cloud : Folder
  const words = () => {
    const names = props.folder.split('/').filter(Boolean)
    return [{ label: current()?.label ?? '', path: '' }, ...names.map((name, index) => ({ label: name, path: names.slice(0, index + 1).join('/') }))]
  }
  // When the words do not fit they fold step by step: first the folders
  // between the place and the open folder become one "..." word, then the
  // place's word joins it. `needed[step]` is the width the words took before
  // that step folded them, so they unfold again once that much is free.
  const [folded, setFolded] = createSignal(0)
  const [cut, setCut] = createSignal(false)
  let element: HTMLDivElement | undefined
  let needed: number[] = []
  const measure = () => {
    if (!element) return
    const names = [...element.querySelectorAll<HTMLElement>('.asset-place-name')]
    const over = names.reduce((sum, name) => sum + Math.max(0, name.scrollWidth - name.clientWidth), 0)
      + Math.max(0, element.scrollWidth - element.clientWidth)
    const step = folded()
    if (over > 0 && words().length > 1 && step < 2) {
      needed[step] = element.clientWidth + over
      setFolded(step === 0 && words().length === 2 ? 2 : step + 1)
      if (step === 0 && words().length === 2) needed[1] = needed[0]!
      requestAnimationFrame(measure)
      return
    }
    if (step > 0 && element.clientWidth >= needed[step - 1]!) {
      setFolded(step === 2 && words().length === 2 ? 0 : step - 1)
      requestAnimationFrame(measure)
      return
    }
    setCut(step > 0 || over > 0)
  }
  createEffect(() => {
    words()
    setFolded(0)
    needed = []
    requestAnimationFrame(measure)
  })
  onMount(() => {
    const observer = new ResizeObserver(() => measure())
    if (element) observer.observe(element)
    onCleanup(() => observer.disconnect())
  })
  const word = (entry: { readonly label: string; readonly path: string }) =>
    <ProductButton class="asset-place-name asset-place-word" variant="ghost" size="compact" data-testid="asset-place-word"
      onClick={() => props.onFolder(entry.path)}>{entry.label}</ProductButton>
  const up = () => <><ProductButton class="asset-place-name asset-place-word" variant="ghost" size="compact" data-testid="asset-place-up" aria-label={message('assets.place.up')}
    onClick={() => props.onFolder(words().at(-2)!.path)}>...</ProductButton><Icon icon={ChevronRight} /></>
  return <div ref={element} class="asset-place" data-tooltip-label={cut() ? words().map((entry) => entry.label).join(' > ') : undefined}>
    <Show when={props.placeIcon !== false ? current() : undefined} keyed>{(place) => <Icon icon={icon(place)} />}</Show>
    <Show when={words().length > 1} fallback={<span class="asset-place-name" data-open="">{words()[0]!.label}</span>}>
      <Show when={folded() < 2} fallback={up()}>
        {word(words()[0]!)}
        <Icon icon={ChevronRight} />
        <Show when={folded() === 1} fallback={<For each={words().slice(1, -1)}>{(entry) => <>{word(entry)}<Icon icon={ChevronRight} /></>}</For>}>
          {up()}
        </Show>
      </Show>
      <span class="asset-place-name" data-open="">{words().at(-1)!.label}</span>
    </Show>
    <ProductMenu label={message('assets.place.label')} icon={ChevronDown} iconOnly fill="quiet" items={[
      ...props.places.map((place) => ({
        label: place.label,
        icon: icon(place),
        labelContent: <span class="asset-place-item">{place.label}<Show when={place.id === props.selectedId}><Icon icon={Check} /></Show></span>,
        ...(place.id === props.selectedId ? { accessibleDescription: message('assets.place.open') } : {}),
        onSelect: () => props.onSelect(place.id),
      })),
      ...(props.onStorage === undefined ? [] : ['separator' as const, { label: message('storagePanel.title'), icon: FolderOpen, onSelect: () => props.onStorage?.() }]),
    ]} />
  </div>
}

/** Rows shown before the row that opens the rest. */
const ROWS_SHOWN = 4

export interface AssetFolderRow {
  readonly id: string
  readonly label: string
  /** Shown at the right only when the place gives it. */
  readonly count?: string | undefined
  readonly tooltip?: string | undefined
}

/**
 * The rows above the files: the folders of the open place, or the model
 * types. The first four, then one row ("128 more folders") that opens the
 * rest in place. `scope` closes them again when it changes.
 */
export function AssetFolderRows(props: {
  readonly rows: readonly AssetFolderRow[]
  readonly icon: LucideIcon
  readonly label: string
  /** The words of the row that opens the rest, given how many it holds. */
  readonly more: (count: number) => string
  readonly scope: string
  readonly onOpen: (id: string) => void
}) {
  const [expanded, setExpanded] = createSignal(false)
  createEffect(() => { props.scope; setExpanded(false) })
  const shown = () => expanded() || props.rows.length <= ROWS_SHOWN ? props.rows : props.rows.slice(0, ROWS_SHOWN)
  return <Show when={props.rows.length > 0}>
    <div class="asset-folders" role="list" aria-label={props.label}>
      <For each={shown()}>{(row) => <div role="listitem">
        <ProductButton class="asset-folder-row" variant="ghost" size="compact" data-testid="asset-folder" data-tooltip-label={row.tooltip} onClick={() => props.onOpen(row.id)}>
          <Icon icon={props.icon} />
          <span class="asset-folder-name">{row.label}</span>
          <Show when={row.count !== undefined}><span class="asset-folder-count">{row.count}</span></Show>
        </ProductButton>
      </div>}</For>
      <Show when={shown().length < props.rows.length}>
        <div role="listitem">
          <ProductButton class="asset-folder-row asset-folder-more" variant="ghost" size="compact" data-testid="asset-folders-more" onClick={() => setExpanded(true)}>
            <Icon icon={ChevronRight} />
            <span class="asset-folder-name">{props.more(props.rows.length - shown().length)}</span>
          </ProductButton>
        </div>
      </Show>
    </div>
  </Show>
}
