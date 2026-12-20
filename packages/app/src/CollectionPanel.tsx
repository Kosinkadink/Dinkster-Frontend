/**
 * Common collection browser: THE one list/grid surface for every browsable
 * collection - Library sources (packs, templates, workflows, history,
 * runs), the asset picker, and whatever arrives next (Manager UI). Source
 * tabs or a compact source select, one search box, grid/list modes with
 * optional persistence, folder navigation, cursor paging, an optional
 * pick/commit mode, and an optional host-owned detail rail.
 *
 * Contract enforcement lives HERE so no source can get it wrong:
 * - the query is debounced then handed to the SOURCE; the view never
 *   filters a loaded page by QUERY (pick-mode compatibility hiding is a
 *   mode concern, not a search: the query still went to the source);
 * - a request generation guard drops stale async results (a slow page for
 *   an old query can never overwrite a newer one), and superseded requests
 *   are additionally ABORTED so well-behaved sources stop transferring;
 * - a changed folder restarts paging exactly like a changed query;
 * - "Load more" appends only while the cursor and generation still match;
 * - thumbnails load lazily (loading=lazy decoding=async) so a page of
 *   entries renders text-first and images fill in as they arrive - 2/10
 *   complete beats 10/10 half-loaded; entries without a thumbnail render
 *   derived initials, never a broken-image box;
 * - entry.ref stays OPAQUE: only the host's pick handler consumes it.
 */

import { batch, createEffect, createMemo, createSignal as createSolidSignal, createUniqueId, For, onCleanup, onMount, Show, untrack, type JSX } from 'solid-js'
import type { CollectionEntry, CollectionPage, CollectionPageRequest, CollectionSource } from '@dinkster/core'
import { requestWithDeadline } from '@dinkster/client'
import { createPageLoad, ProductCopyButton, ProductDisclosure, ProductLink, ProductTabs, ProductPanelMessage, ProductRetryButton, ProductSearchInput, ProductButton as SharedButton, ProductScrollbar } from '@dinkster/ui'
import Grid2X2 from 'lucide-solid/icons/grid-2x2'
import List from 'lucide-solid/icons/list'
import X from 'lucide-solid/icons/x'
import { initialsOf, readCollectionViewMode, safeLocalStorage, writeCollectionViewMode, type CollectionViewMode } from './collections.js'
import { Icon } from './Icon.js'
import { useAppMessage } from './locale.js'
import { ProductSelect } from './ProductSelect.js'
import { ProductButton } from './ProductControls.js'
import { ProductEmptyState } from './ProductSurfaces.js'
import { CollectionImage } from './CollectionImage.js'
import { appFailure, type AppFailure } from './request-failure.js'
import { useSignal } from './solid-adapter.js'
import { DinksterPackGroup, isDinksterPack } from './pack-display.js'
import RotateCcw from 'lucide-solid/icons/rotate-ccw'

const PAGE_SIZE = 24
const DEBOUNCE_MS = 120

export type CollectionPanelStateKind = 'loading' | 'empty' | 'no-match' | 'no-compatible' | 'error'

export interface CollectionPanelState {
  readonly kind: CollectionPanelStateKind
  readonly query: string
  readonly sourceLabel: string
  readonly message?: string | undefined
}

export function CollectionPanel(props: {
  readonly sources: readonly CollectionSource[]
  readonly initialSourceId?: string
  readonly initialFolder?: string
  /** A canvas row can own the filter input while this panel owns its results. */
  readonly search?: {
    readonly query: () => string
    readonly input: () => HTMLInputElement | undefined
  }
  /** Optional host-owned source rail. The default flat tabs remain unchanged. */
  readonly sourceRail?: (controls: {
    readonly selectedId: () => string
    readonly select: (id: string) => void
  }) => JSX.Element
  /** A host-owned path replaces the default source, breadcrumb and view controls. */
  readonly navigation?: (controls: {
    readonly selectedId: () => string
    /** Opens a source, at one of its folders when given. */
    readonly select: (id: string, folder?: string) => void
    readonly folder: () => string
    /** The folder rows of the open page, when the host draws them (hostFolders). */
    readonly folders: () => readonly CollectionEntry[]
    readonly navigate: (path: string) => void
    readonly query: () => string
    readonly mode: () => CollectionViewMode
    readonly setMode: (mode: CollectionViewMode) => void
    readonly firstLoadFailed: () => boolean
  }) => JSX.Element
  readonly recursive?: boolean
  /** The host draws folder rows itself, through navigation's folders, instead of in the list. */
  readonly hostFolders?: boolean
  /** Host-owned filter values sent with every page, such as the kind of file. */
  readonly hostFilters?: Readonly<Record<string, string>>
  /** Hide the "N of M" count under the list. */
  readonly hideCount?: boolean
  readonly virtualize?: boolean
  readonly sort?: CollectionPageRequest['sort']
  /** Optional entry activation (open frozen view, insert blueprint, ...). */
  readonly onActivate?: (sourceId: string, entry: CollectionEntry) => void
  /** Hosts own the transfer format; collections only expose the row gesture. */
  readonly drag?: {
    readonly enabled: (entry: CollectionEntry, owner?: string) => boolean
    readonly start: (entry: CollectionEntry, event: DragEvent, owner?: string) => void
  }
  /** Optional handler for per-entry actions (entry.actions clicks). */
  readonly onAction?: (sourceId: string, entry: CollectionEntry, actionId: string) => unknown
  /** Source-scoped toolbar operations (bulk clear, ...), host-provided. */
  readonly sourceActions?: readonly { sourceId: string; id: string; label: string; visible?: (owner: string | undefined) => boolean }[]
  /** Host actions placed after the view toggle, scoped to the selected source. */
  readonly toolbarActions?: (sourceId: string, state: { readonly items: readonly CollectionEntry[]; readonly query: string }) => JSX.Element
  /**
   * `owner` is the COMMITTED page's owner (CollectionPage owner): the
   * backend whose entries are actually on screen, not whatever backend is
   * current when the click lands. It is undefined while a first-page
   * refresh is in flight (stale items may still be visible) and for local
   * sources - hosts must treat undefined as "no page-scoped target".
   */
  readonly onSourceAction?: (sourceId: string, actionId: string, owner?: string) => void
  /** Bump to re-fetch the current page (live corpus changed upstream). */
  readonly refreshTick?: () => number
  readonly pageSize?: number
  /** Scroll continuation is opt-in; other hosts retain the Load more control. */
  readonly pagination?: 'button' | 'scroll'
  /**
   * Source picker presentation: 'tabs' (default, panel hosts) or 'select'
   * (compact embeddings like widget popups, aria-label "Source").
   */
  readonly variant?: 'tabs' | 'select'
  /** First-render mode when no persisted preference applies. */
  readonly defaultMode?: CollectionViewMode
  /** Hosts with a row-only contract omit the grid switch and stored view preference. */
  readonly listOnly?: boolean
  readonly groupPacks?: boolean
  /** A list heading and its controls appear only after entries arrive or a search is active. */
  readonly populatedTitle?: string
  /** Replace row contents while retaining selection, paging, keyboard navigation and guarded actions. */
  readonly entryContent?: (entry: () => CollectionEntry, selected: () => boolean,
    scope: { readonly sourceId: () => string; readonly folder: () => string; readonly mode: () => CollectionViewMode }) => JSX.Element
  /**
   * localStorage key persisting the grid/list mode. Scope is the host's
   * decision: a shared key makes the same surface feel the same across
   * embeddings. Absent = mode is ephemeral. A changed key reads its own
   * stored mode, or defaultMode.
   */
  readonly modeKey?: string
  /** Search prominence and Assets-local state presentation. */
  readonly searchPriority?: 'toolbar' | 'primary'
  readonly searchLabel?: string
  readonly searchPlaceholder?: string
  readonly countLabel?: (count: number, total: number) => string
  readonly errorMessage?: string
  readonly renderState?: (state: CollectionPanelState) => JSX.Element
  readonly entryFallback?: (entry: CollectionEntry) => JSX.Element
  /** An editor shown in place of an entry's title, such as while it is renamed; undefined shows the title. */
  readonly titleEditor?: (entry: CollectionEntry) => JSX.Element | undefined
  /** Exact-match filter values applied before the first page loads. */
  readonly initialFilters?: Readonly<Record<string, string>>
  /**
   * Pick mode: entries the predicate refuses are hidden by default (folders
   * always show - they navigate, never pick). Adapters may retain disabled
   * informational rows. A click or Enter on a pickable entry hands it to
   * onPick immediately. The adapter narrows entry.ref itself.
   */
  readonly pick?: {
    readonly pickable: (entry: CollectionEntry) => boolean
    readonly onPick: (entry: CollectionEntry) => void
    /** Select first; Enter or double-click commits. The host supplies the use button in its rail. */
    readonly confirm?: boolean
    /** Keep informational or disabled entries visible. Hidden remains the default. */
    readonly visible?: (entry: CollectionEntry) => boolean
    /**
     * Host-owned highlight: rows render as selected exactly when this says
     * so (the host's staged selection), not from the panel's private
     * last-clicked row, so unstaging (Remove) visibly clears rows and
     * multi-select highlights every staged row. Roving focus still follows
     * the last-clicked row.
     */
    readonly selected?: (entry: CollectionEntry) => boolean
    /** Multiple rows may be selected at once; sets aria-multiselectable. */
    readonly multi?: boolean
  }
  /**
   * One-shot initial selection: the first matching fresh page selects the
   * first visible non-folder entry while the user has not selected
   * anything. This remains armed across folder pages so a reopened picker
   * can reach a nested current value, but any explicit file selection or
   * source switch disarms it. Hosts narrow entry.ref themselves; this
   * surface never inspects it.
   */
  readonly initialSelection?: (entry: CollectionEntry) => boolean
  readonly reveal?: { query: string; matches: (entry: CollectionEntry) => boolean } | undefined
  /**
   * Host-owned rail rendered beside the items (details, inspections, ...).
   * Receives a live selected-entry accessor so the rail keeps its layout
   * while its selection changes.
   */
  readonly detailRail?: (entry: () => CollectionEntry | undefined, placement: 'inline' | 'rail') => JSX.Element
  /** Inline in name view, below the grid in picture view; other hosts keep a rail. */
  readonly detailPlacement?: 'rail' | 'inline'
  /** Keep toolbar search/view/actions mounted when the first load fails. */
  readonly keepControlsOnError?: boolean
  /** Show the loading state immediately without waiting for the debounce delay. */
  readonly immediateLoading?: boolean
  /** Status rendered directly below the loaded rows (or below an empty state). */
  readonly afterItems?: () => JSX.Element
  /** Escape pressed anywhere inside the panel. */
  readonly onEscape?: () => void
}) {
  const message = useAppMessage()
  const storage = safeLocalStorage()
  const [sourceId, setSourceId] = createSolidSignal(props.initialSourceId ?? props.sources[0]?.id ?? '')
  const initialMode = (): CollectionViewMode => props.listOnly === true ? 'list' : props.modeKey !== undefined
    ? readCollectionViewMode(storage, props.modeKey, props.defaultMode ?? 'list')
    : props.defaultMode ?? 'list'
  const [mode, setModeSignal] = createSolidSignal<CollectionViewMode>(initialMode())
  let modeKey = props.modeKey
  createEffect(() => {
    if (props.modeKey === modeKey) return
    modeKey = props.modeKey
    setModeSignal(untrack(initialMode))
  })
  const [localQuery, setQuery] = createSolidSignal('')
  const query = () => props.search?.query() ?? localQuery()
  const [folder, setFolder] = createSolidSignal(props.initialFolder ?? '')
  const [filters, setFilters] = createSolidSignal<Readonly<Record<string, string>>>(props.initialFilters ?? {})
  const [items, setItems] = createSolidSignal<readonly CollectionEntry[]>([])
  const [cursor, setCursor] = createSolidSignal<string | undefined>(undefined)
  const [total, setTotal] = createSolidSignal<number | undefined>(undefined)
  const [disabledActions, setDisabledActions] = createSolidSignal<readonly string[]>([])
  const [loading, setLoading] = createSolidSignal(false)
  const [error, setError] = createSolidSignal<AppFailure>()
  const errorMessage = () => {
    const failure = error()
    if (!failure) return undefined
    return failure.key === 'collection.state.failed'
      ? props.errorMessage ?? message(failure.key, { source: source()?.label.toLocaleLowerCase() ?? '' })
      : message(failure.key, failure.params)
  }
  const pageLoad = createPageLoad<CollectionPage>()
  // Owner of the COMMITTED page (see onSourceAction). Invalidated the
  // moment a first-page refresh starts: the old items stay visible until
  // the replacement resolves, but page-scoped actions must not treat them
  // as current - the refresh may be re-paging against a different backend.
  const [pageOwner, setPageOwner] = createSolidSignal<string | undefined>(undefined)
  const [selectedId, setSelectedId] = createSolidSignal<string | undefined>(undefined)
  const [expandedIds, setExpandedIds] = createSolidSignal<ReadonlySet<string>>(new Set())
  const instanceId = createUniqueId()
  const resultsId = `collection-results-${instanceId}`
  const descriptionId = `collection-description-${instanceId}`
  let rootEl: HTMLDivElement | undefined
  let searchEl: HTMLInputElement | undefined
  const clearSearch = (): void => {
    const input = props.search?.input() ?? searchEl
    if (input === undefined || input.value === '') return
    input.value = ''
    input.dispatchEvent(new InputEvent('input', { bubbles: true }))
  }

  const source = (): CollectionSource | undefined => props.sources.find((s) => s.id === sourceId())
  const readRevision = createMemo(() => {
    props.refreshTick?.()
    const revision = source()?.readRevision
    return revision === undefined ? () => 0 : useSignal(revision)
  })

  createEffect(() => {
    if (source() === undefined) setSourceId(props.sources[0]?.id ?? '')
  })

  const filterOptions = (filter: NonNullable<CollectionSource['filters']>[number]) => {
    void items()
    const options = filter.options()
    const active = filters()[filter.id]
    return [
      { id: '', label: message('collection.filter.all', { filter: filter.label.toLowerCase() }), value: '' },
      ...(active !== undefined && active !== '' && !options.some((option) => option.value === active)
        ? [{ id: active, label: active, value: active }]
        : []),
      ...options.map((option) => ({ id: option.value, label: option.label, value: option.value })),
    ]
  }

  const activeFilters = (): readonly { readonly id: string; readonly label: string; readonly value: string; readonly valueLabel: string }[] =>
    (source()?.filters ?? []).flatMap((filter) => {
      const value = filters()[filter.id]
      if (value === undefined || value === '') return []
      return [{
        id: filter.id,
        label: filter.label,
        value,
        valueLabel: filter.options().find((option) => option.value === value)?.label ?? value,
      }]
    })

  const clearFilter = (id: string): void => {
    setFilters({ ...filters(), [id]: '' })
  }

  const setMode = (next: CollectionViewMode): void => {
    setModeSignal(next)
    if (props.modeKey !== undefined) writeCollectionViewMode(storage, props.modeKey, next)
    // Mode switch keeps selection; put focus back on the selected row so
    // keyboard navigation continues from where the user was.
    queueMicrotask(() => focusEntry(selectedId()))
  }

  // Pick-mode visibility: unpickable entries hide by default, folders
  // always show, and adapters may retain informational disabled rows.
  // This is capability filtering of a page the SOURCE already ranked -
  // never a substitute for source-owned query filtering.
  const listedItems = (): readonly CollectionEntry[] =>
    props.hostFolders === true ? items().filter((entry) => entry.folder === undefined) : items()
  const hostFolderEntries = (): readonly CollectionEntry[] =>
    props.hostFolders === true ? items().filter((entry) => entry.folder !== undefined) : []
  const visibleItems = (): readonly CollectionEntry[] =>
    props.pick
      ? listedItems().filter((entry) => entry.folder !== undefined || props.pick!.pickable(entry) || props.pick!.visible?.(entry) === true)
      : listedItems()

  const visibleChildren = (entry: CollectionEntry): readonly CollectionEntry[] =>
    (entry.children ?? []).filter((child) => !props.pick || props.pick.pickable(child) || props.pick.visible?.(child) === true)

  const [packsExpanded, setPacksExpanded] = createSolidSignal<boolean>()
  const firstPartyPacks = () => props.groupPacks ? visibleItems().filter((entry) => isDinksterPack(entry.id)) : []
  const otherItems = () => props.groupPacks ? visibleItems().filter((entry) => !isDinksterPack(entry.id)) : visibleItems()
  const entryKeys = createMemo(() => otherItems().map((entry) => JSON.stringify([sourceId(), entry.owner, entry.id])))
  let itemsEl: HTMLDivElement | undefined
  const [viewportTop, setViewportTop] = createSolidSignal(0)
  const [viewportHeight, setViewportHeight] = createSolidSignal(800)
  const [viewportWidth, setViewportWidth] = createSolidSignal(0)
  const [columns, setColumns] = createSolidSignal(1)
  const [pageHeights, setPageHeights] = createSolidSignal<ReadonlyMap<number, number>>(new Map())
  const [rowHeight, setRowHeight] = createSolidSignal(40)
  const [focusedPage, setFocusedPage] = createSolidSignal<number>()
  const entryPageSize = () => props.pagination === 'scroll'
    ? Math.ceil((props.pageSize ?? PAGE_SIZE) / columns()) * columns()
    : Math.max(entryKeys().length, 1)
  const entryPages = createMemo(() => Array.from({ length: Math.ceil(entryKeys().length / entryPageSize()) }, (_, index) => index))
  const selectedPage = createMemo(() => {
    const index = otherItems().findIndex((entry) => entry.id === selectedId())
    return index < 0 ? -1 : Math.floor(index / entryPageSize())
  })
  const estimatedHeight = (page: number) => Math.ceil(Math.min(entryPageSize(), entryKeys().length - page * entryPageSize()) / columns()) * rowHeight()
    - (mode() === 'grid' ? 8 : page === entryPages().length - 1 ? 1 : 0)
  const pageOffsets = createMemo(() => {
    let offset = 0
    return entryPages().map((page) => {
      const top = offset
      offset += (pageHeights().get(page) ?? estimatedHeight(page)) + (mode() === 'grid' ? 8 : 0)
      return { top, bottom: offset }
    })
  })
  const pageMounted = (page: number) => !props.virtualize || page === 0 || page === selectedPage() || page === focusedPage()
    || (pageOffsets()[page]!.bottom >= viewportTop() - 800 && pageOffsets()[page]!.top <= viewportTop() + viewportHeight() + 800)
  const updateViewport = () => {
    if (!props.virtualize || !itemsEl) return
    batch(() => {
      setColumns(mode() === 'grid' ? getComputedStyle(itemsEl!).gridTemplateColumns.split(' ').length : 1)
      setViewportTop(itemsEl!.scrollTop)
      setViewportHeight(itemsEl!.clientHeight || 800)
      setViewportWidth(itemsEl!.clientWidth)
    })
  }
  const observeViewport = (element: HTMLDivElement) => {
    itemsEl = element
    if (!props.virtualize) return
    const observer = new ResizeObserver(updateViewport)
    observer.observe(element)
    queueMicrotask(updateViewport)
    onCleanup(() => observer.disconnect())
  }
  createEffect(() => {
    if (!props.virtualize) return
    sourceId(); folder(); query(); mode(); viewportWidth(); columns()
    setPageHeights(new Map())
    queueMicrotask(updateViewport)
  })
  const packsOpen = () => query().trim() !== '' || (packsExpanded() ?? otherItems().length === 0)

  // A non-pickable parent with visible pickable/informational children is a
  // presentation group, not an option. Its children stay in the one list.
  const pickGroupChildren = (entry: CollectionEntry): readonly CollectionEntry[] | undefined => {
    if (!props.pick || entry.folder !== undefined || props.pick.pickable(entry)) return undefined
    const children = visibleChildren(entry)
    return children.length > 0 ? children : undefined
  }

  const entriesByKey = createMemo(() => new Map(visibleItems().map((entry) => [JSON.stringify([sourceId(), entry.owner, entry.id]), entry])))
  const navigableItems = createMemo((): readonly CollectionEntry[] => [...(packsOpen() ? firstPartyPacks() : []), ...otherItems()].flatMap((entry) => [
    ...(pickGroupChildren(entry) ?? [entry]),
    ...(pickGroupChildren(entry) === undefined && expandedIds().has(entry.id) ? visibleChildren(entry) : []),
  ]))
  const entryIndices = createMemo(() => new Map(navigableItems().map((entry, index) => [entry.id, index])))

  const mixedKinds = createMemo(() => new Set(navigableItems().map((entry) => entry.kind).filter((kind) => kind !== undefined)).size > 1)

  const selectedEntry = (): CollectionEntry | undefined => navigableItems().find((e) => e.id === selectedId())
  const selectedElementId = (): string | undefined => {
    const selected = selectedId()
    const index = selected === undefined ? -1 : navigableItems().findIndex((entry) => entry.id === selected)
    return index < 0 ? undefined : `${resultsId}-entry-${index}`
  }

  const panelState = (): CollectionPanelState | undefined => {
    if (visibleItems().length > 0) return undefined
    const common = { query: query().trim(), sourceLabel: source()?.label ?? '' }
    if (firstLoadFailed()) return { ...common, kind: 'error', message: errorMessage() }
    if (loading() && pageLoad.value() === undefined) return (props.immediateLoading || pageLoad.loading()) ? { ...common, kind: 'loading' } : undefined
    if (props.pick && items().length > 0) return { ...common, kind: 'no-compatible' }
    if (hostFolderEntries().length > 0) return undefined
    if (common.query !== '' || activeFilters().length > 0) return { ...common, kind: 'no-match' }
    return { ...common, kind: 'empty' }
  }

  const firstLoadFailed = (): boolean => error() !== undefined && visibleItems().length === 0
    && (pageLoad.value() === undefined || pageLoad.value()?.error !== undefined)
  const inlineReadStatus = (): boolean => props.keepControlsOnError === true || source()?.loadingLabel !== undefined
  const showCount = (): boolean => props.hideCount !== true && !firstLoadFailed() && total() !== undefined && items().filter((entry) => entry.folder === undefined).length < total()!

  const searchDescription = (): string => {
    if (loading() && total() === undefined && visibleItems().length === 0) return message('collection.description.loading', { source: source()?.label ?? '' })
    if (error() && total() === undefined) return message('collection.description.error', { source: source()?.label ?? '' })
    const state = panelState()
    if (state?.kind === 'loading') return message('collection.description.loading', { source: state.sourceLabel })
    if (state?.kind === 'error') return message('collection.description.error', { source: state.sourceLabel })
    if (state?.kind === 'no-match') return message('collection.description.noMatches', { source: state.sourceLabel })
    if (state?.kind === 'no-compatible') return message('collection.description.noAvailable', { source: state.sourceLabel })
    if (state?.kind === 'empty') return message('collection.description.empty', { source: state.sourceLabel })
    const count = total() ?? visibleItems().length
    return message('collection.result.count', { count, source: source()?.label ?? message('collection.result.collectionFallback') })
  }

  const toggleExpanded = (id: string): void => {
    const next = new Set(expandedIds())
    if (next.has(id)) next.delete(id)
    else next.add(id)
    setExpandedIds(next)
  }

  // Stale-response guard: only the newest request generation may write.
  // The abort controller is defense-in-depth on top of it: aborting lets
  // sources stop wasted transfers, but a source that ignores the signal
  // still cannot overwrite newer results.
  let generation = 0
  let loadedScope = ''
  let loadedOwner: object | undefined
  let controller: AbortController | undefined
  let readingScope: { owner: object; key: string } | undefined
  let refreshPending = false
  // One-shot: armed until a fresh page in the navigated folder contains
  // the initial row. A non-recursive root page cannot contain a nested
  // current asset, so folder navigation must not disarm it prematurely.
  let pendingInitialSelection = props.initialSelection
  createEffect(() => {
    const request = props.reveal
    if (!request) return
    setSourceId(props.sources[0]?.id ?? '')
    setFolder('')
    setSelectedId(undefined)
    setQuery(request.query)
    pendingInitialSelection = request.matches
  })

  const runPage = (append: boolean, delay = 0): void => {
    const src = source()
    if (!src) return
    const cur = append ? cursor() : undefined
    const req = {
      query: query().trim(),
      limit: props.pageSize ?? PAGE_SIZE,
      filters: { ...filters(), ...props.hostFilters },
      ...(props.recursive !== undefined ? { recursive: props.recursive } : {}),
      ...(props.sort !== undefined ? { sort: props.sort } : {}),
      ...(src.folders === true && folder() !== '' ? { folder: folder() } : {}),
      ...(cur !== undefined ? { cursor: cur } : {}),
    }
    const identity = src.readIdentity?.() ?? { owner: src, key: '' }
    const scope = JSON.stringify(['collection', identity.key, src.id, req.query, Object.entries(req.filters).sort(), req.folder, req.recursive, req.sort, req.limit])
    if (!append && readingScope?.owner === identity.owner && readingScope.key === scope) {
      refreshPending = true
      return
    }
    const gen = ++generation
    controller?.abort()
    controller = new AbortController()
    const controllerSignal = controller.signal
    readingScope = { owner: identity.owner, key: scope }
    refreshPending = false
    const changed = scope !== loadedScope || identity.owner !== loadedOwner
    const previous = append ? untrack(items) : []
    let retainedItems: readonly CollectionEntry[] = []
    if (!append && changed) {
      if (itemsEl) itemsEl.scrollTop = 0
      if (rootEl) rootEl.scrollTop = 0
      setViewportTop(0)
      setFocusedPage(undefined)
    }
    setLoading(true)
    if (changed) setError(undefined)
    if (!append) setPageOwner(undefined)
    const reading = pageLoad.load(async () => {
      if (src.ready !== undefined) await src.ready
      controllerSignal.throwIfAborted()
      return requestWithDeadline(async (signal) => {
        const request = { ...req, signal: AbortSignal.any([controllerSignal, signal]),
          onPage: (page: CollectionPage) => queueMicrotask(() => {
            if (gen !== generation || refreshPending || request.signal?.aborted || loadedScope !== scope || loadedOwner !== identity.owner) return
            batch(() => {
              setItems([...new Map([...retainedItems, ...page.items].map((entry) => [entry.id, entry])).values()])
              setTotal(undefined)
            })
          }),
        } satisfies CollectionPageRequest
        const refreshCount = append ? 0 : untrack(pageLoad.value)?.items.length ?? 0
        if (delay > 0) await new Promise<void>((resolve) => setTimeout(resolve, delay))
        request.signal.throwIfAborted()
        let page = await src.page(request)
        const refreshed = [...page.items]
        // Refresh the loaded range, not just its first page, so readers do not lose later rows.
        while (page.cursor !== undefined && page.error === undefined && refreshed.length < refreshCount) {
          request.signal.throwIfAborted()
          page = await src.page({ ...request, cursor: page.cursor })
          refreshed.push(...page.items)
        }
        return { ...page, items: append ? [...new Map([...previous, ...refreshed].map((entry) => [entry.id, entry])).values()] : refreshed }
      })
    }, { cache: { owner: identity.owner, key: scope }, cacheable: (page) => page.error === undefined })
    if (!append && changed) {
      const kept = untrack(pageLoad.value)
      batch(() => {
        setItems(kept?.items ?? [])
        setCursor(kept?.cursor)
        setTotal(kept?.total)
        setDisabledActions(kept?.disabledActions ?? [])
        setSelectedId(undefined)
      })
      loadedScope = scope
      loadedOwner = identity.owner
    }
    retainedItems = untrack(items)
    void reading.then(() => {
        if (gen !== generation) return // a newer query/source superseded us
        // Finish an unsettled read instead of restarting it for every event.
        // Its answer is not current when another refresh arrived meanwhile.
        readingScope = undefined
        if (refreshPending) { untrack(() => runPage(false)); return }
        if (pageLoad.error()) throw pageLoad.error()
        const page = pageLoad.value()!
        loadedScope = scope
        loadedOwner = identity.owner
        // Preserve row focus across refreshed pages. If the row disappears,
        // use the roving stop; never steal focus from a nested control.
        const active = document.activeElement
        const focusedRowId = !append && active instanceof HTMLElement
          && rootEl?.contains(active) === true && active.dataset['entry'] !== undefined
          ? active.dataset['entry']
          : undefined
        setItems(page.error === undefined ? page.items : [...new Map([...retainedItems, ...page.items].map((entry) => [entry.id, entry])).values()])
        setCursor(page.cursor)
        setTotal(page.total)
        setDisabledActions(page.disabledActions ?? [])
        setPageOwner(page.owner)
        setError(page.error === undefined ? undefined : { key: 'collection.state.failed', retryable: true })
        setLoading(false)
        // A page that does not fill the list never scrolls, so ask for the next one here.
        if (page.error === undefined) requestAnimationFrame(() => { if (gen === generation && itemsEl && itemsEl.clientHeight > 0) loadNearEnd(itemsEl) })
        if (!append && pendingInitialSelection !== undefined && selectedId() === undefined) {
          const match = pendingInitialSelection
          const entry = navigableItems().find((e) => e.folder === undefined && match(e))
          if (entry !== undefined) {
            pendingInitialSelection = undefined
            setSelectedId(entry.id)
          }
        }
        if (focusedRowId !== undefined) {
          queueMicrotask(() => {
            focusEntry(visibleItems().some((e) => e.id === focusedRowId) ? focusedRowId : rovingId(), true, false)
          })
        }
      })
      .catch((reason: unknown) => {
        if (gen !== generation) return // superseded (incl. our own abort)
        readingScope = undefined
        if (refreshPending) { untrack(() => runPage(false)); return }
        if (scope !== loadedScope) {
          setItems([])
          setTotal(undefined)
        }
        if (!append) setPageOwner(undefined)
        setCursor(undefined)
        setLoading(false)
        setError(appFailure(reason, 'collection.state.failed'))
      })
  }

  // First page: immediately on source/folder switch and refresh ticks,
  // debounced on typing.
  let lastQuery = ''
  let lastSource = ''
  createEffect(() => {
    const q = query()
    const s = sourceId()
    props.reveal
    readRevision()()
    const f = JSON.stringify([filters(), props.hostFilters])
    folder()
    props.recursive
    props.sort
    props.refreshTick?.()
    const typed = q !== lastQuery && s === lastSource
    void f
    if (s !== lastSource) setSelectedId(undefined) // refresh ticks keep selection
    lastQuery = q
    lastSource = s
    // Identity and retained rows change now; only the network read is debounced.
    runPage(false, typed ? DEBOUNCE_MS : 0)
  })
  onCleanup(() => {
    generation++ // orphan any in-flight page
    controller?.abort()
  })

  const switchSource = (id: string, path = ''): void => {
    batch(() => {
      pendingInitialSelection = undefined
      setSourceId(id)
      setFolder(path)
      setSelectedId(undefined)
    })
  }

  const navigateFolder = (path: string): void => {
    batch(() => {
      setFolder(path)
      setSelectedId(undefined)
    })
  }

  const focusEntry = (id: string | undefined, focus = true, reveal = true): void => {
    if (id === undefined) return
    if (props.virtualize && reveal) {
      const index = otherItems().findIndex((entry) => entry.id === id || entry.children?.some((child) => child.id === id))
      if (index >= 0) {
        const page = Math.floor(index / entryPageSize())
        if (!pageMounted(page)) {
          setFocusedPage(page)
          if (itemsEl) itemsEl.scrollTop = pageOffsets()[page]!.top
          updateViewport()
        }
      }
    }
    const entry = [...rootEl?.querySelectorAll<HTMLElement>('[data-entry]') ?? []]
      .find((element) => element.dataset.entry === id)
    if (entry == null) return
    let viewport = entry.parentElement
    while (viewport && rootEl?.contains(viewport) && !/^(auto|scroll)$/.test(getComputedStyle(viewport).overflowY))
      viewport = viewport.parentElement
    const scrolls = viewport !== null && rootEl?.contains(viewport) === true
    if (focus) entry.focus({ preventScroll: !reveal || scrolls })
    if (!reveal || viewport === null || !scrolls) return
    const entryRect = entry.getBoundingClientRect()
    const viewportRect = viewport.getBoundingClientRect()
    if (entryRect.bottom > viewportRect.bottom) viewport.scrollTop = Math.ceil(viewport.scrollTop + entryRect.bottom - viewportRect.bottom)
    else if (entryRect.top < viewportRect.top) viewport.scrollTop = Math.floor(viewport.scrollTop + entryRect.top - viewportRect.top)
  }

  createEffect(() => {
    if (!props.detailRail) return
    const id = selectedId()
    queueMicrotask(() => focusEntry(id, false))
  })

  // Roving tab index: exactly one row is Tab-reachable - the selected row,
  // or the first visible row when nothing is selected. Every other row is
  // click/arrow-focusable only (tabindex -1), so Tab enters the list once
  // instead of walking every entry.
  const rovingId = (): string | undefined => {
    const rows = navigableItems()
    const sel = selectedId()
    return sel !== undefined && rows.some((e) => e.id === sel) ? sel : rows[0]?.id
  }

  /** Activate an entry: folders navigate; pick mode selects and hands the
   * pickable entry to onPick immediately; panel mode toggles selection +
   * onActivate. Confirming pickers wait for Enter or double-click. */
  const activate = (entry: CollectionEntry, commit = false): void => {
    if (props.search !== undefined && loading()) return
    if (entry.folder !== undefined) {
      navigateFolder(entry.folder.path)
      return
    }
    pendingInitialSelection = undefined
    if (props.pick) {
      if (!props.pick.pickable(entry)) return
      setSelectedId(entry.id)
      if (!props.pick.confirm || commit) props.pick.onPick(entry)
      return
    }
    setSelectedId(selectedId() === entry.id ? undefined : entry.id)
    props.onActivate?.(sourceId(), entry)
  }

  /**
   * A dialog opened from a row, such as the viewer, sits inside the row in the
   * DOM; its presses and keys are its own and never select rows or close the panel.
   */
  const fromNestedDialog = (event: Event): boolean => {
    const dialog = event.target instanceof Element ? event.target.closest('dialog') : null
    return dialog !== null && rootEl?.contains(dialog) === true
  }

  const keydown = (event: KeyboardEvent): void => {
    if (fromNestedDialog(event)) return
    if (event.key === 'Escape' && props.onEscape) {
      event.preventDefault()
      props.onEscape()
      return
    }
    // Row navigation anchors on the focused row when there is one (roving
    // focus): a row can hold focus without being selected yet, and arrows
    // must move from THERE, not from stale selection state. Only keys ON
    // the row itself navigate/commit: controls nested inside it (entry
    // action buttons, rail inputs) keep their native key behavior - Enter
    // on a Library action must click the action, never re-activate the
    // row out from under it.
    const target = event.target instanceof HTMLElement ? event.target : undefined
    const row = target?.closest<HTMLElement>('[data-entry]')
    if (!row || target !== row) return
    const rows = navigableItems()
    let index = rows.findIndex((e) => e.id === row.dataset['entry'])
    if (index < 0) index = rows.findIndex((e) => e.id === selectedId())
    if (event.key === 'Enter') {
      const entry = rows[index]
      if (entry) {
        event.preventDefault()
        activate(entry, !props.pick?.confirm || selectedId() === entry.id)
      }
      return
    }
    if (event.key === 'Home') index = 0
    else if (event.key === 'End') index = rows.length - 1
    else if (event.key.startsWith('Arrow')) {
      index = Math.max(0, Math.min(rows.length - 1, index + (event.key === 'ArrowLeft' || event.key === 'ArrowUp' ? -1 : 1)))
    } else return
    event.preventDefault()
    const entry = rows[index]
    if (entry) {
      if (entry.folder === undefined) pendingInitialSelection = undefined
      setSelectedId(entry.id)
      queueMicrotask(() => focusEntry(entry.id))
    }
  }

  const Thumb = (p: { entry: CollectionEntry }) => {
    const fallback = () => props.entryFallback?.(p.entry)
      ?? <span class="collection-initials" aria-hidden="true">{initialsOf(p.entry.title)}</span>
    return <Show when={!props.groupPacks || !isDinksterPack(p.entry.id)}><CollectionImage entry={p.entry} class="collection-thumb" alt="" fallback={fallback()} /></Show>
  }

  const Details = (p: { entry: CollectionEntry }) => (
    <dl class="collection-details" data-testid="collection-details">
      <For each={p.entry.details ?? []}>
        {(d) => (
          <>
            <dt data-tooltip-label={d.title} data-tooltip-visible-label>{d.label}</dt>
            <dd data-tooltip-label={d.title} data-tooltip-visible-label>{d.text}</dd>
          </>
        )}
      </For>
    </dl>
  )

  // Entry actions render on the SELECTED entry only; a click routes to the
  // action handler and never doubles as activation (stopPropagation).
  const Actions = (p: { entry: CollectionEntry }) => (
    <div class="collection-actions" data-testid="collection-actions" onClick={(event) => event.stopPropagation()}>
      <For each={p.entry.actions ?? []}>
        {(a) => <Show when={a.id === 'copy-link'} fallback={<ProductButton
          class="collection-action"
          size="compact"
          data-testid="collection-action"
          data-action={a.id}
          variant={a.id === 'delete' || a.id === 'remove' ? 'danger' : 'accent'}
          data-tone={a.id === 'delete' || a.id === 'remove' ? 'danger' : 'accent'}
          onClick={(e) => {
            e.stopPropagation()
            props.onAction?.(sourceId(), p.entry, a.id)
          }}
        >
          {a.label}
        </ProductButton>}>
          <ProductCopyButton data-density="panel" fill="outline" label={a.label}
            data-testid="collection-action" data-action={a.id}
            copy={async () => { await props.onAction?.(sourceId(), p.entry, a.id) }} />
        </Show>}
      </For>
    </div>
  )

  // Highlight state: the host's staged selection when it provides one
  // (pick mode), else the panel's own last-clicked row.
  const highlighted = (entry: CollectionEntry): boolean =>
    props.pick?.selected !== undefined ? props.pick.selected(entry) : entry.id === selectedId()

  const Entry = (p: { entry: CollectionEntry; child?: boolean }) => (
    <div
      id={`${resultsId}-entry-${entryIndices().get(p.entry.id) ?? -1}`}
      classList={{
        'collection-entry': true,
        'dinkster-list-row': mode() === 'list',
        'collection-child': p.child === true,
        selected: highlighted(p.entry),
        'collection-entry-open': props.detailPlacement === 'inline' && mode() === 'list' && p.entry.id === selectedId(),
        folder: p.entry.folder !== undefined,
        disabled: props.pick !== undefined && p.entry.folder === undefined && !props.pick.pickable(p.entry),
      }}
      data-testid="collection-entry"
      data-entry={p.entry.id}
      role="option"
      draggable={props.drag?.enabled(p.entry, pageOwner()) === true}
      onDragStart={(event) => {
        if (!props.drag) return
        if ((event.target as Element).closest('button, input, textarea, a') ||
            !props.drag.enabled(p.entry, pageOwner())) { event.preventDefault(); return }
        props.drag.start(p.entry, event, pageOwner())
      }}
      aria-selected={highlighted(p.entry)}
      aria-disabled={props.pick !== undefined && p.entry.folder === undefined && !props.pick.pickable(p.entry) ? 'true' : undefined}
      // A host that draws its own entry content already shows these facts, and the tooltip would cover the rows under it.
      data-tooltip-label={props.entryContent === undefined ? `${p.entry.title}${p.entry.subtitle ? `\n${p.entry.subtitle}` : ''}` : undefined}
      tabindex={p.entry.id === rovingId() ? '0' : '-1'}
      onClick={(event) => { if (!fromNestedDialog(event)) activate(p.entry) }}
      onDblClick={(event) => { if (props.pick?.confirm && !fromNestedDialog(event)) activate(p.entry, true) }}
    >
      <Show when={props.detailPlacement === 'inline' && mode() === 'list' && p.entry.id === selectedId()} fallback={<>
      <Show when={props.entryContent} fallback={<>
      <Thumb entry={p.entry} />
      <div class="collection-text">
        <Show when={props.titleEditor?.(p.entry)} fallback={<span class="collection-title">{p.entry.title}</span>}>
          {(editor) => editor()}
        </Show>
        <Show when={p.entry.subtitle}>
          <span class="collection-subtitle">{p.entry.subtitle}</span>
        </Show>
        <Show when={(p.entry.badges ?? []).length > 0 || (mixedKinds() && p.entry.kind !== undefined)}>
          <span class="collection-badges">
            <Show when={mixedKinds() && p.entry.kind !== undefined}>
              <span class="collection-badge" data-badge={p.entry.kind}>{p.entry.kind}</span>
            </Show>
            <For each={p.entry.badges}>{(b) => <span class="collection-badge" data-badge={b.toLocaleLowerCase()}>{b}</span>}</For>
          </span>
        </Show>
      </div>
      </>}>
        {(render) => render()(() => p.entry, () => p.entry.id === selectedId(), { sourceId, folder, mode })}
      </Show>
      <Show when={(p.entry.children ?? []).length > 0}>
        <ProductButton size="compact"
          type="button"
          class="collection-expand"
          data-testid="collection-expand"
          aria-controls={`${resultsId}-group-${p.entry.id}`}
          aria-expanded={expandedIds().has(p.entry.id)}
          aria-label={message(expandedIds().has(p.entry.id) ? 'collection.group.collapse' : 'collection.group.expand', { count: p.entry.children!.length })}
          onClick={(event) => {
            event.stopPropagation()
            toggleExpanded(p.entry.id)
          }}
        >
          {message(expandedIds().has(p.entry.id) ? 'collection.action.hideRuns' : 'collection.action.showRuns')}
        </ProductButton>
      </Show>
      <Show when={props.entryContent === undefined && props.detailRail === undefined && p.entry.id === selectedId() && p.entry.description}>
        <p>{p.entry.description}</p>
      </Show>
      <Show when={props.variant !== 'select' && props.entryContent === undefined && props.detailRail === undefined && p.entry.id === selectedId() && (p.entry.details ?? []).length > 0}>
        <Details entry={p.entry} />
      </Show>
      <Show when={props.entryContent === undefined && p.entry.id === selectedId() && (p.entry.actions ?? []).length > 0}>
        <Actions entry={p.entry} />
      </Show>
      </>}>
        <div class="collection-inline-detail" onClick={(event) => event.stopPropagation()}>{props.detailRail?.(() => p.entry, 'inline')}</div>
      </Show>
    </div>
  )

  const Group = (p: { entry: CollectionEntry; children: readonly CollectionEntry[] }) => {
    const labelId = `${resultsId}-group-${encodeURIComponent(p.entry.id)}-label`
    return (
      <section class="collection-group" data-testid="collection-group" role="presentation">
        <header id={labelId} class="collection-group-header">
          <span class="collection-title">{p.entry.title}</span>
          <Show when={(p.entry.badges ?? []).length > 0}>
            <span class="collection-badges">
              <For each={p.entry.badges}>{(badge) => <span class="collection-badge" data-badge={badge.toLocaleLowerCase()}>{badge}</span>}</For>
            </span>
          </Show>
        </header>
        <div class="collection-group-entries" role="group" aria-labelledby={labelId}>
          <For each={p.children}>{(child) => <Entry entry={child} child />}</For>
        </div>
      </section>
    )
  }

  const SourceControl = () => (
    <Show when={props.sources.length > 1 || props.sourceRail !== undefined}>
    <Show
      when={props.variant === 'select'}
      fallback={
        <Show when={props.sourceRail} fallback={
          <ProductTabs
            ariaLabel={message('collection.source.ariaLabel')}
            selectedId={sourceId()}
            onSelect={switchSource}
            tabs={props.sources.map((entrySource) => ({ id: entrySource.id, label: entrySource.label, panel: undefined, dataAttributes: { 'data-source': entrySource.id, 'data-testid': 'collection-source' } }))}
          />
        }>
          {(rail) => rail()({ selectedId: sourceId, select: switchSource })}
        </Show>
      }
    >
      <ProductSelect
        context="collection-source-select"
        testId="collection-source-select"
        ariaLabel={message('collection.source.ariaLabel')}
        selectedId={sourceId()}
        options={props.sources.map((entrySource) => ({ id: entrySource.id, label: entrySource.label, value: entrySource.id }))}
        onSelect={(option) => switchSource(option.value)}
      />
    </Show>
    </Show>
  )

  const FilterControls = () => (
    <For each={source()?.filters ?? []}>
      {(filter) => (
        <ProductSelect
          context="collection-filter"
          testId={`collection-filter-${filter.id}`}
          ariaLabel={filter.label}
          selectedId={filters()[filter.id] ?? ''}
          options={filterOptions(filter)}
          onSelect={(option) => setFilters({ ...filters(), [filter.id]: option.value })}
        />
      )}
    </For>
  )

  const StatePresentation = (stateProps: { readonly state: CollectionPanelState }) => (
    <div
      classList={{ 'collection-state': true, 'collection-error': stateProps.state.kind === 'error' }}
      data-testid={stateProps.state.kind === 'error' ? 'collection-error' : 'collection-empty'}
      data-collection-state={stateProps.state.kind}
    >
      <Show when={stateProps.state.kind !== 'error'} fallback={
        <ProductPanelMessage tone="error" message={stateProps.state.message ?? props.errorMessage ?? message('collection.state.failed', { source: stateProps.state.sourceLabel.toLocaleLowerCase() })} detail={error()?.detail} action={error()?.retryable
          ? <ProductRetryButton data-testid="collection-retry" pending={loading()} onClick={() => runPage(false)} /> : undefined} />
      }>
      {props.renderState?.(stateProps.state) ?? (
        <ProductEmptyState
          tone={stateProps.state.kind === 'loading' ? 'loading' : 'empty'}
          title={stateProps.state.kind === 'loading'
            ? message('collection.state.loading')
            : stateProps.state.kind === 'no-match'
                ? message('collection.state.noMatches')
                : stateProps.state.kind === 'no-compatible'
                  ? message('collection.state.noAvailable')
                  : message('collection.state.empty')}
        />
      )}
      </Show>
    </div>
  )

  const searchKeyDown = (event: KeyboardEvent): void => {
    if (event.isComposing) return
    if (event.key === 'Escape' && event.currentTarget instanceof HTMLInputElement && event.currentTarget.value !== '') {
      event.preventDefault()
      event.stopPropagation()
      clearSearch()
      return
    }
    if (event.key === 'ArrowDown' && navigableItems().length > 0) {
      event.preventDefault()
      focusEntry(rovingId())
    }
    if (event.key === 'Enter' && props.search !== undefined && navigableItems().length > 0) {
      event.preventDefault()
      const entry = navigableItems().find((item) => item.id === rovingId())
      if (entry !== undefined) activate(entry)
    }
  }

  createEffect(() => {
    const input = props.search?.input()
    if (input === undefined) return
    input.setAttribute('role', 'combobox')
    input.setAttribute('aria-expanded', 'true')
    input.setAttribute('aria-controls', resultsId)
    input.setAttribute('aria-autocomplete', 'list')
    input.setAttribute('aria-busy', String(loading()))
    input.addEventListener('keydown', searchKeyDown)
    onCleanup(() => input.removeEventListener('keydown', searchKeyDown))
  })

  const SearchControl = () => <Show when={props.search === undefined}>
    <span class="collection-search-field">
      <ProductSearchInput
        value={query()}
        placeholder={props.searchPlaceholder ?? message('collection.search.placeholder')}
        role="combobox"
        aria-autocomplete="list"
        aria-expanded="true"
        aria-haspopup="listbox"
        aria-controls={resultsId}
        aria-describedby={descriptionId}
        aria-activedescendant={selectedElementId()}
        aria-busy={loading()}
        aria-label={props.searchLabel ?? message('collection.search.label')}
        clearLabel={message('collection.search.clear', { label: (props.searchLabel ?? message('collection.search.label')).toLocaleLowerCase() })}
        data-testid="collection-search"
        density="panel"
        autocomplete="off"
        ref={(element) => { searchEl = element }}
        onInput={(event) => setQuery(event.currentTarget.value)}
        onKeyDown={searchKeyDown}
      />
      <span id={descriptionId} class="collection-search-description">{searchDescription()}</span>
    </span>
  </Show>

  const Controls = () => props.searchPriority === 'primary'
    ? <>
        <SearchControl />
        <Show when={activeFilters().length > 0}>
          <div class="collection-active-filters" data-testid="collection-active-filters" aria-label={message('collection.filter.active')}>
            <For each={activeFilters()}>{(filter) => (
              <ProductButton size="compact" type="button" class="collection-active-filter" aria-label={message('collection.action.removeFilter', { filter: filter.label })} onClick={() => clearFilter(filter.id)}>
                <span>{filter.label}: {filter.valueLabel}</span>
                <Icon icon={X} />
              </ProductButton>
            )}</For>
          </div>
        </Show>
        <Show when={props.navigation === undefined}><SourceControl /></Show>
        <Show when={(source()?.filters ?? []).length > 0}>
          <ProductDisclosure surface="collection-filters" title={message('collection.filter.title')}>
            <div class="collection-filter-controls"><FilterControls /></div>
          </ProductDisclosure>
        </Show>
      </>
    : <><Show when={props.navigation === undefined}><SourceControl /></Show><FilterControls /><SearchControl /></>

  const loadNearEnd = (viewport: HTMLElement): void => {
    if (props.pagination === 'scroll' && !loading() && cursor() !== undefined
      && viewport.scrollHeight - viewport.scrollTop - viewport.clientHeight <= viewport.clientHeight / 2) runPage(true)
  }

  return (
    <div
      class="collection-panel"
      data-testid="collection-panel"
      data-layout={visibleItems().length <= 3 && cursor() === undefined ? 'sparse' : 'filled'}
      data-search-priority={props.searchPriority ?? 'toolbar'}
      data-detail-placement={props.detailPlacement ?? 'rail'}
      ref={rootEl}
      onKeyDown={keydown}
      onScroll={(event) => loadNearEnd(event.currentTarget)}
    >
      <Show when={props.populatedTitle === undefined || items().length > 0 || query() !== ''}>
      <Show when={!firstLoadFailed() && props.populatedTitle}>{(title) => <h3 class="run-section-title">{title()}</h3>}</Show>
      <div class="collection-toolbar">
        <Show when={!firstLoadFailed() || props.keepControlsOnError} fallback={<Show when={props.navigation === undefined}><SourceControl /></Show>}>
        <Controls />
        <For each={(props.sourceActions ?? []).filter((a) => a.sourceId === sourceId() && a.visible?.(pageOwner()) !== false)}>
          {(a) => (
            <ProductButton
              class="collection-source-action"
              size="compact"
              variant={a.id === 'clear' ? 'danger' : 'secondary'}
              data-testid="collection-source-action"
              data-action={a.id}
              disabled={loading() || disabledActions().includes(a.id)}
              onClick={() => props.onSourceAction?.(sourceId(), a.id, pageOwner())}
            >
              {a.label}
            </ProductButton>
          )}
        </For>
        <Show when={props.listOnly !== true && props.navigation === undefined}><ProductButton size="compact"
          class="collection-mode"
          data-testid="collection-mode"
          data-tooltip-label={message(mode() === 'list' ? 'collection.mode.grid' : 'collection.mode.list')}
          aria-label={message(mode() === 'list' ? 'collection.mode.grid' : 'collection.mode.list')}
          onClick={() => setMode(mode() === 'list' ? 'grid' : 'list')}
        >
          <Show when={mode() === 'list'} fallback={<Icon icon={List} />}>
            <Icon icon={Grid2X2} />
          </Show>
        </ProductButton></Show>
        {props.toolbarActions?.(sourceId(), { get items() { return visibleItems() }, get query() { return query() } })}
        </Show>
      </div>
      </Show>

      {props.navigation?.({ selectedId: sourceId, select: switchSource, folder, folders: hostFolderEntries, navigate: navigateFolder, query, mode, setMode, firstLoadFailed })}
      <Show when={source()?.folders === true && props.navigation === undefined && !firstLoadFailed()}>
        <nav class="collection-folders" data-testid="collection-folders" aria-label={message('collection.folder.ariaLabel')}>
          <ProductLink href="#" aria-current={folder() === '' ? 'page' : undefined} onClick={(event) => { event.preventDefault(); navigateFolder('') }}>{message('collection.folder.root')}</ProductLink>
          <For each={folder().split('/').filter(Boolean)}>
            {(part, index) => (
              <>
                <span class="collection-folder-separator" aria-hidden="true">/</span>
                <ProductLink
                  href="#"
                  aria-current={index() === folder().split('/').filter(Boolean).length - 1 ? 'page' : undefined}
                  onClick={(event) => { event.preventDefault(); navigateFolder(folder().split('/').filter(Boolean).slice(0, index() + 1).join('/')) }}
                >
                  {part}
                </ProductLink>
              </>
            )}
          </For>
        </nav>
      </Show>

      <Show when={error() !== undefined && !firstLoadFailed() && (!inlineReadStatus() || visibleItems().length === 0)}>
        <div class="collection-continuation-error">
          <StatePresentation state={{ kind: 'error', query: query().trim(), sourceLabel: source()?.label ?? '', message: errorMessage() }} />
        </div>
      </Show>

      <div class="collection-content" classList={{ 'dinkster-page-load-answer': pageLoad.value() !== undefined }} data-arrival={pageLoad.kept() || inlineReadStatus() ? 'none' : 'fade'}>
        <Show
          when={visibleItems().length > 0}
          fallback={
            <><div id={resultsId} class="collection-state-list" role="listbox" aria-label={message('collection.result.ariaLabel', { source: source()?.label ?? message('collection.result.collectionFallback') })}>
              <Show when={panelState()}>{(state) => <StatePresentation state={state()} />}</Show>
              <Show when={props.afterItems}>{(after) => <div class="collection-after-items" role="presentation">{after()()}</div>}</Show>
            </div><ProductScrollbar /></>
          }
        >
          <div
            id={resultsId}
            ref={observeViewport}
            classList={{ 'collection-items': true, grid: mode() === 'grid', list: mode() === 'list', 'dinkster-list-rows': mode() === 'list' }}
            data-testid="collection-items"
            data-mode={mode()}
            role="listbox"
            onScroll={(event) => { setViewportTop(event.currentTarget.scrollTop); loadNearEnd(event.currentTarget) }}
            aria-label={message('collection.result.ariaLabel', { source: source()?.label ?? message('collection.result.collectionFallback') })}
            aria-multiselectable={props.pick?.multi === true ? 'true' : undefined}
          >
            <Show when={firstPartyPacks().length > 0}>
              <DinksterPackGroup count={firstPartyPacks().length} open={packsOpen()} onToggle={setPacksExpanded}>
                <Show when={packsOpen()}><For each={firstPartyPacks()}>{(entry) => <Entry entry={entry} child />}</For></Show>
              </DinksterPackGroup>
            </Show>
            <For each={entryPages()}>{(page) => {
              let element!: HTMLDivElement
              createEffect(() => {
                if (props.virtualize) element.style.height = !pageMounted(page)
                  ? `${pageHeights().get(page) ?? estimatedHeight(page)}px` : ''
              })
              onMount(() => {
                if (!props.virtualize) return
                const observer = new ResizeObserver(([entry]) => {
                  if (!entry || !pageMounted(page)) return
                  const height = entry.borderBoxSize?.[0]?.blockSize ?? element.getBoundingClientRect().height
                  if (height <= 0) return
                  // The unfinished last page can still grow on the next response.
                  if ((page + 1) * entryPageSize() < entryKeys().length)
                    setPageHeights((previous) => new Map(previous).set(page, height))
                  if (selectedPage() !== page) {
                    const first = element.querySelector<HTMLElement>('[data-entry]')
                    if (first) setRowHeight(mode() === 'grid'
                      ? (height + 8) / Math.ceil(Math.min(entryPageSize(), entryKeys().length - page * entryPageSize()) / columns())
                      : first.getBoundingClientRect().height)
                  }
                })
                observer.observe(element)
                onCleanup(() => observer.disconnect())
              })
              return <div ref={element} class="collection-item-page" classList={{ 'collection-virtual-page': props.virtualize === true }} role="presentation"
                onFocusIn={() => setFocusedPage(page)}>
            <Show when={pageMounted(page)}>
            <For each={entryKeys().slice(page * entryPageSize(), (page + 1) * entryPageSize())}>
              {(key) => {
                const [, , id] = JSON.parse(key) as [string, string | null, string]
                const [entry, setEntry] = createSolidSignal(untrack(() => entriesByKey().get(key)!))
                // Snapshot changes must not mark every unchanged row's descendants pending.
                createEffect(() => setEntry(() => entriesByKey().get(key)!))
                return <Show when={pickGroupChildren(entry())} fallback={
                  <>
                    <Entry entry={entry()} />
                    <Show when={expandedIds().has(id)}>
                      <div id={`${resultsId}-group-${id}`} class="collection-children" role="group" aria-label={message('collection.group.runsIn', { title: entry().title })}>
                        {/* Keyed by id, like the rows above, so a re-page keeps a chosen child's own state. */}
                        <For each={visibleChildren(entry()).map((child) => child.id)}>{(childId) => (
                          <Show when={visibleChildren(entry()).find((child) => child.id === childId)}>{(child) => <Entry entry={child()} child />}</Show>
                        )}</For>
                      </div>
                    </Show>
                  </>
                }>
                  {(children) => <Group entry={entry()} children={children()} />}
                </Show>
              }}
            </For>
            </Show>
            </div>}}</For>
            <Show when={inlineReadStatus()}><Show when={error() !== undefined} fallback={<Show when={loading() && source()?.loadingLabel}>
              <div class="collection-continuation-error"><ProductEmptyState tone="loading" title={source()!.loadingLabel!} /></div>
            </Show>}>
              <div class="collection-continuation-error">
                <StatePresentation state={{ kind: 'error', query: query().trim(), sourceLabel: source()?.label ?? '', message: errorMessage() }} />
              </div>
            </Show></Show>
            <Show when={props.afterItems}>{(after) => <div class="collection-after-items" role="presentation">{after()()}</div>}</Show>
          </div>
          <ProductScrollbar />
        </Show>
        <Show when={(props.detailPlacement !== 'inline' || mode() === 'grid') && (!loading() && !firstLoadFailed() || visibleItems().length > 0)}>
          {props.detailRail?.(selectedEntry, 'rail')}
        </Show>
      </div>
      <ProductScrollbar />

      <Show when={showCount() || (props.pagination !== 'scroll' && cursor() !== undefined)}>
      <div class="collection-footer" data-count={showCount() ? '' : undefined}>
        <Show when={showCount()}>
          <span class="collection-total" data-testid="collection-total">
            {props.countLabel?.(items().filter((entry) => entry.folder === undefined).length, total()!)
              ?? message('collection.result.total', { count: items().filter((entry) => entry.folder === undefined).length, total: total()! })}
          </span>
        </Show>
        <Show when={props.pagination !== 'scroll' && cursor() !== undefined}>
          <ProductButton
            size="compact"
            data-testid="collection-more"
            disabled={loading()}
            onClick={() => runPage(true)}
          >
            {message('collection.action.loadMore')}
          </ProductButton>
        </Show>
      </div>
      </Show>
    </div>
  )
}
