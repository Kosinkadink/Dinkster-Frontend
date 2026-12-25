import { children, createRenderEffect, createSignal, createUniqueId, For, onCleanup, onMount, Show, type JSX } from 'solid-js'
import { useFieldFocus } from './field-focus.js'
import { ProductScrollbar } from './scroll.js'
import { scrollTabRow } from './tab-scroll.js'

export interface ProductTab {
  readonly id: string
  readonly label: JSX.Element
  readonly domId?: string
  readonly panelId?: string
  readonly accessibleName?: string
  /** Document adornments stay outside the tab button. */
  readonly leading?: JSX.Element
  readonly trailing?: JSX.Element
  /** A name editor replaces the button rather than nesting a field inside it. */
  readonly editor?: JSX.Element
  readonly panel?: JSX.Element
  readonly disabled?: boolean
  readonly dataAttributes?: Readonly<Record<`data-${string}`, string | undefined>>
}

interface ProductTabsBaseProps {
  readonly tabs: readonly ProductTab[]
  readonly orientation?: 'horizontal' | 'vertical'
  readonly id?: string
  readonly class?: 'dock-zone-tabs' | 'dock-zone-tabs dock-zone-title-only'
  /** Actions rendered in the tab row, after the tablist (e.g. host chrome). */
  readonly trailing?: JSX.Element
  readonly draggedId?: string | undefined
  readonly dropSlot?: { readonly beforeId: string | undefined } | undefined
}

type ProductTabsAccessibleName =
  | { readonly ariaLabel: string; readonly ariaLabelledBy?: never }
  | { readonly ariaLabel?: never; readonly ariaLabelledBy: string }

type ProductTabsSelection<Select = (id: string) => void> =
  | {
      readonly selectedId: string | undefined
      readonly defaultSelectedId?: never
      readonly onSelect: Select
    }
  | {
      readonly selectedId?: never
      readonly defaultSelectedId?: string
      readonly onSelect?: Select
    }

export type ProductTabsProps = ProductTabsBaseProps & ProductTabsAccessibleName & (
  | ({ readonly appearance: 'document' } & ProductTabsSelection<(id: string, event?: MouseEvent | KeyboardEvent) => void>)
  | ({ readonly appearance?: never } & ProductTabsSelection)
)

const enabled = (tabs: readonly ProductTab[], id: string | undefined): id is string =>
  id !== undefined && tabs.some((tab) => tab.id === id && tab.disabled !== true)

const nearestEnabled = (tabs: readonly ProductTab[], index: number): string | undefined => {
  if (tabs.length === 0) return undefined
  const anchor = Math.max(0, Math.min(index, tabs.length - 1))
  for (let distance = 0; distance < tabs.length; distance += 1) {
    const after = tabs[anchor + distance]
    if (after !== undefined && after.disabled !== true) return after.id
    const before = tabs[anchor - distance]
    if (before !== undefined && before.disabled !== true) return before.id
  }
  return undefined
}

const assertUniqueIds = (tabs: readonly ProductTab[]): void => {
  const ids = new Set<string>()
  for (const tab of tabs) {
    if (ids.has(tab.id)) throw new Error(`ProductTabs requires unique tab ids: ${tab.id}`)
    ids.add(tab.id)
  }
}

export function ProductTabs(props: ProductTabsProps) {
  useFieldFocus()
  assertUniqueIds(props.tabs)
  const generatedId = createUniqueId()
  const baseId = () => props.id ?? `product-tabs-${generatedId}`
  const initial = enabled(props.tabs, props.defaultSelectedId)
    ? props.defaultSelectedId
    : nearestEnabled(props.tabs, 0)
  const [uncontrolledSelected, setUncontrolledSelected] = createSignal(initial)
  const [resolvedSelected, setResolvedSelected] = createSignal(
    enabled(props.tabs, props.selectedId) ? props.selectedId : initial,
  )
  let root!: HTMLDivElement
  let tablist!: HTMLDivElement
  let marker!: HTMLSpanElement
  const [direction, setDirection] = createSignal<'forward' | 'backward'>('forward')
  const [scrolling, setScrolling] = createSignal(false)
  let motionSelected = resolvedSelected()
  const measureMark = () => {
    if (props.appearance === 'document') return
    const selected = tablist.querySelector<HTMLElement>('[aria-selected="true"]')
    marker.hidden = !selected || selected.hidden
    if (!selected || selected.hidden) return
    marker.style.left = `${selected.offsetLeft}px`
    marker.style.top = `${selected.offsetTop}px`
    marker.style.width = `${selected.offsetWidth}px`
    marker.style.height = `${selected.offsetHeight}px`
  }
  onMount(() => {
    if (typeof ResizeObserver !== 'function') return
    const observer = new ResizeObserver(measureMark)
    observer.observe(tablist)
    onCleanup(() => observer.disconnect())
  })
  createRenderEffect(() => {
    const selected = resolvedSelected()
    const ids = props.tabs.map((tab) => tab.id)
    if (selected !== motionSelected) {
      setDirection(ids.indexOf(selected!) >= ids.indexOf(motionSelected!) ? 'forward' : 'backward')
      motionSelected = selected
    }
    queueMicrotask(measureMark)
  })
  let previousTabs = props.tabs
  let previousSelected = resolvedSelected()
  let focusedId: string | undefined
  let reportedRepair: string | undefined
  const isControlled = Object.prototype.hasOwnProperty.call(props, 'selectedId')

  const tabId = (id: string): string => tabOf(id).domId ?? `${baseId()}-tab-${encodeURIComponent(id)}`
  const panelId = (id: string): string => tabOf(id).panelId ?? `${baseId()}-panel-${encodeURIComponent(id)}`
  const tabIds = (): readonly string[] => props.tabs.map((tab) => tab.id)
  const tabOf = (id: string): ProductTab => props.tabs.find((tab) => tab.id === id)!

  const select = (id: string, event?: MouseEvent | KeyboardEvent): void => {
    if (!enabled(props.tabs, id) || (resolvedSelected() === id && !(props.appearance === 'document' && event))) return
    if (!isControlled) {
      setUncontrolledSelected(id)
      setResolvedSelected(id)
    }
    if (props.appearance === 'document' && event) props.onSelect?.(id, event)
    else props.onSelect?.(id)
  }

  const focusTab = (fromId: string, direction: -1 | 1 | 'first' | 'last', event: KeyboardEvent): void => {
    const available = props.tabs.filter((tab) => tab.disabled !== true)
    if (available.length === 0) return
    const current = available.findIndex((tab) => tab.id === fromId)
    const next = direction === 'first'
      ? available[0]
      : direction === 'last'
        ? available.at(-1)
        : available[(current + direction + available.length) % available.length]
    tablist.querySelector<HTMLButtonElement>(`[role="tab"][data-tab-id="${CSS.escape(next!.id)}"]`)?.focus()
    if (props.appearance === 'document') select(next!.id, event)
  }

  createRenderEffect(() => {
    const tabs = props.tabs
    assertUniqueIds(tabs)
    const desired = isControlled ? props.selectedId : uncontrolledSelected()
    if (enabled(tabs, desired)) {
      setResolvedSelected(desired)
      previousTabs = tabs
      previousSelected = desired
      reportedRepair = undefined
      return
    }

    const previousIndex = Math.max(0, previousTabs.findIndex((tab) => tab.id === previousSelected))
    const replacement = nearestEnabled(tabs, previousIndex)
    const repairFocus = focusedId === previousSelected
    setResolvedSelected(replacement)
    if (!isControlled) setUncontrolledSelected(replacement)

    const repairKey = `${desired ?? ''}:${replacement ?? ''}`
    if (replacement !== undefined && reportedRepair !== repairKey) {
      reportedRepair = repairKey
      props.onSelect?.(replacement)
    }
    if (repairFocus && replacement !== undefined) {
      focusedId = replacement
      queueMicrotask(() => {
        const active = document.activeElement
        if (active !== null && active !== document.body && !root.contains(active)) return
        root.querySelector<HTMLButtonElement>(`[role="tab"][data-tab-id="${CSS.escape(replacement)}"]`)?.focus()
      })
    }
    previousTabs = tabs
    previousSelected = replacement
  })

  createRenderEffect(() => {
    if (props.appearance === 'document') return
    const selected = resolvedSelected()
    if (selected === undefined) return
    queueMicrotask(() => {
      tablist
        .querySelector<HTMLElement>(`[role="tab"][data-tab-id="${CSS.escape(selected)}"]`)
        ?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' })
    })
  })

  // A strip that scrolls keeps the drop slot in sight where it opens.
  const revealSlot = (slot: HTMLElement): void => {
    queueMicrotask(() => slot.scrollIntoView?.({ block: 'nearest', inline: 'nearest' }))
  }

  // Cache action slots: JSX getters can otherwise recreate controls and overwrite refs.
  const trailing = children(() => props.trailing)
  const tablistRow = (<>
    <Show when={props.appearance === 'document'}>
      <div class="dinkster-visually-hidden" role="tablist" aria-label={props.ariaLabel}
        aria-labelledby={props.ariaLabelledBy} aria-owns={tabIds().map(tabId).join(' ')} />
    </Show>
    <div
      ref={tablist}
      class={props.appearance === 'document' ? 'workflow-tablist' : 'product-tablist'}
      role={props.appearance === 'document' ? undefined : 'tablist'}
      aria-label={props.appearance === 'document' ? undefined : props.ariaLabel}
      aria-labelledby={props.appearance === 'document' ? undefined : props.ariaLabelledBy}
      aria-orientation={props.appearance === 'document' ? undefined : props.orientation ?? 'horizontal'}
      data-tooltip-session={props.appearance === 'document' ? 'workflow-tabs' : undefined}
      data-tooltip-session-return={props.appearance === 'document' ? '' : undefined}
      on:wheel={props.appearance === 'document' ? scrollTabRow : undefined}
      data-scrolling={scrolling() ? '' : undefined}
      onScroll={() => setScrolling(true)}
      onScrollEnd={() => setScrolling(false)}
    >
        <For each={tabIds()}>
          {(id) => {
            const label = children(() => tabOf(id).label)
            const leading = children(() => tabOf(id).leading)
            const actions = children(() => tabOf(id).trailing)
            const editor = children(() => tabOf(id).editor)
            const trigger = (<button
              {...tabOf(id).dataAttributes}
              id={tabId(id)}
              type="button"
              class={props.appearance === 'document' ? 'tab-select' : 'product-tab'}
              data-tab-id={id}
              data-dragged={props.draggedId === id ? 'true' : undefined}
              role="tab"
              aria-label={tabOf(id).accessibleName}
              aria-selected={resolvedSelected() === id}
              aria-controls={tabOf(id).panel === undefined && tabOf(id).panelId === undefined ? undefined : panelId(id)}
              disabled={tabOf(id).disabled}
              tabindex={resolvedSelected() === id ? 0 : -1}
              onFocus={() => {
                focusedId = id
                if (props.appearance !== 'document') select(id)
              }}
              onFocusOut={() => {
                if (focusedId === id) focusedId = undefined
              }}
              onClick={(event) => select(id, event)}
              onKeyDown={(event) => {
                const orientation = props.orientation ?? 'horizontal'
                const direction = event.key === (orientation === 'horizontal' ? 'ArrowRight' : 'ArrowDown')
                  ? 1
                  : event.key === (orientation === 'horizontal' ? 'ArrowLeft' : 'ArrowUp')
                    ? -1
                    : event.key === 'Home'
                      ? 'first'
                      : event.key === 'End'
                        ? 'last'
                        : undefined
                if (direction === undefined) return
                event.preventDefault()
                focusTab(id, direction, event)
              }}
            >
              {label()}
            </button>)
            return <>
              <Show when={props.dropSlot !== undefined && props.dropSlot.beforeId === id}>
                <div ref={revealSlot} class={props.appearance === 'document' ? 'tab-drop-slot' : 'panel-tab-drop-slot'} aria-hidden="true" />
              </Show>
              <Show when={props.appearance === 'document'} fallback={trigger}>
                <div {...tabOf(id).dataAttributes} data-tab-id={id}
                  class={resolvedSelected() === id
                    ? props.draggedId === id ? 'tab active dragging' : 'tab active'
                    : props.draggedId === id ? 'tab dragging' : 'tab'}>
                  {leading()}
                  <Show when={editor() !== undefined} fallback={trigger}><span class="tab-select">{editor()}</span></Show>
                  {actions()}
                </div>
              </Show>
            </>
          }}
        </For>
        <Show when={props.dropSlot !== undefined && props.dropSlot.beforeId === undefined}>
          <div ref={revealSlot} class={props.appearance === 'document' ? 'tab-drop-slot' : 'panel-tab-drop-slot'} aria-hidden="true" />
        </Show>
        <Show when={props.appearance === 'document'}>{trailing()}</Show>
        <span ref={marker} class="product-tab-mark" aria-hidden="true" hidden />
      </div>
    <ProductScrollbar />
  </>)
  return (
    <div ref={root} id={props.id} data-tab-direction={direction()} data-appearance={props.appearance} class={props.class === 'dock-zone-tabs dock-zone-title-only' ? 'product-tabs dock-zone-tabs dock-zone-title-only' : props.class === 'dock-zone-tabs' ? 'product-tabs dock-zone-tabs' : 'product-tabs'}>
      {props.appearance !== 'document' && trailing() !== undefined
        ? <div class="product-tabs-header">{tablistRow}{trailing()}</div>
        : tablistRow}
      <For each={tabIds().filter((id) => tabOf(id).panel !== undefined)}>
        {(id) => (
          <><div
            id={panelId(id)}
            class="product-tabpanel"
            role="tabpanel"
            aria-labelledby={tabId(id)}
            tabindex={resolvedSelected() === id ? 0 : -1}
            hidden={resolvedSelected() !== id}
          >
            {tabOf(id).panel}
          </div><ProductScrollbar /></>
        )}
      </For>
    </div>
  )
}
