import { createEffect, createMemo, createRenderEffect, createRoot, createSignal, createUniqueId, For, Index, getOwner, on, onCleanup, onMount, Show, type Component, type JSX } from 'solid-js'
import type { MenuActionItem, MenuItem, ResolvedMenuGroup } from '@dinkster/core'
import ChevronDown from 'lucide-solid/icons/chevron-down'
import ChevronLeft from 'lucide-solid/icons/chevron-left'
import ChevronRight from 'lucide-solid/icons/chevron-right'
import X from 'lucide-solid/icons/x'
import PanelLeft from 'lucide-solid/icons/panel-left'
import Settings from 'lucide-solid/icons/settings'
import { ContextMenu } from './ContextMenu.js'
import { Icon } from './Icon.js'
import {
  clampZoneSplit,
  MAX_ZONE_SPLIT,
  MIN_ZONE_SPLIT,
  zonePlacement,
  type DockZoneId,
} from './dock-layout.js'
import { aggregatePanelIndicators, type PanelDescriptor, type PanelIndicator, type PanelPage } from './panels.js'
import { ProductTabs, type ProductTab } from './ProductTabs.js'
import type { ShellRegion } from './shell-layout.js'
import type { PanelDragModel, PanelDragTabFit } from './panel-drag.js'
import { useAppMessage } from './locale.js'
import { createProductMenuPresence, ProductButton, ProductIcon, ProductIconButton, ProductResizeHandle, ProductTooltip, scrollTabRow, type VisibleTooltip } from '@dinkster/ui'

/** The page each panel body shows, as the body reports it to its host. */
function createPanelPages() {
  const [pages, setPages] = createSignal<ReadonlyMap<string, PanelPage>>(new Map())
  return {
    page: (id: string | undefined): PanelPage | undefined => id === undefined ? undefined : pages().get(id),
    show: (id: string, page: PanelPage | undefined): void => {
      setPages((current) => {
        const next = new Map(current)
        if (page === undefined) next.delete(id)
        else next.set(id, page)
        return next
      })
    },
  }
}

/**
 * Goes back one level on Escape while the panel shows a page. Controls that
 * use Escape themselves (menus, choices, inline editors) prevent it first.
 */
export function backOnEscape(page: () => PanelPage | undefined, root: () => HTMLElement | undefined) {
  return (event: KeyboardEvent): void => {
    const current = page()
    if (event.key !== 'Escape' || event.defaultPrevented || event.isComposing || current === undefined) return
    event.preventDefault()
    event.stopPropagation()
    goBack(current, root())
  }
}

function goBack(page: PanelPage, root: HTMLElement | undefined): void {
  page.back()
  // The control that went back is gone with the page; keep focus in the panel.
  queueMicrotask(() => {
    if (document.activeElement && document.activeElement !== document.body) return
    root?.querySelector<HTMLElement>('[data-panel-title], [role="tab"][aria-selected="true"]')?.focus()
  })
}

/**
 * A panel header's title: the panel's name, or the path to the page its body
 * shows ("Storage > Add a mount"), where the panel's name goes back to the
 * first page. A page opened from another page, a header too narrow for the
 * whole path, or a header whose tab already names the panel (`compact`)
 * shows one back arrow button before the page's name instead. `title`
 * renders the host's own title element around the given text.
 */
export function PanelHeading(props: {
  readonly name: string
  readonly page: PanelPage | undefined
  readonly compact?: boolean
  readonly title: (text: string, ref: (element: HTMLElement) => void) => JSX.Element
}) {
  const message = useAppMessage()
  let root!: HTMLDivElement
  let titleElement: HTMLElement | undefined
  // The heading width at which the whole path fits again, while it does not.
  const [fitsFrom, setFitsFrom] = createSignal<number>()
  const fixed = (): boolean => props.compact === true || props.page?.nested === true
  const compact = (): boolean => fixed() || fitsFrom() !== undefined
  const measure = (): void => {
    if (props.page === undefined || fixed() || titleElement === undefined) return
    const fitWidth = fitsFrom()
    if (fitWidth === undefined) {
      const overflow = titleElement.scrollWidth - titleElement.clientWidth
      if (overflow > 0) setFitsFrom(root.clientWidth + overflow)
    } else if (root.clientWidth >= fitWidth) {
      setFitsFrom(undefined)
      measure()
    }
  }
  createEffect(on(() => [props.page?.title, props.name], () => { setFitsFrom(undefined); queueMicrotask(measure) }))
  // A page that opens moves focus to its name unless the page took focus
  // itself, so Escape and Tab start from the page rather than from nowhere.
  createEffect(on(() => props.page?.title, (title) => {
    if (title === undefined) return
    queueMicrotask(() => { if (!sectionRoot()?.contains(document.activeElement)) titleElement?.focus() })
  }))
  onMount(() => {
    const observer = new ResizeObserver(measure)
    observer.observe(root)
    onCleanup(() => observer.disconnect())
  })
  const sectionRoot = (): HTMLElement | undefined => root.closest<HTMLElement>('[data-panel-host]') ?? undefined
  return (
    <div ref={root} class="panel-heading" data-compact={compact() ? 'true' : undefined}>
      <Show when={props.page} keyed>{(page) => (
        <Show when={!compact()} fallback={
          <ProductIconButton icon={ChevronLeft} fill="outline" data-testid="panel-page-back"
            label={page.nested === true ? message('shell.panel.back') : message('shell.panel.backTo', { panel: props.name })}
            onClick={() => goBack(page, sectionRoot())} />
        }>
          <ProductButton fill="quiet" data-testid="panel-page-parent" onClick={() => goBack(page, sectionRoot())}>{props.name}</ProductButton>
          <ProductIcon icon={ChevronRight} />
        </Show>
      )}</Show>
      <Show when={props.page !== undefined || props.compact !== true}>
        {props.title(props.page?.title ?? props.name, (element) => { titleElement = element })}
      </Show>
    </div>
  )
}

export function ShellTooltip(props: { readonly tip: VisibleTooltip }) {
  const message = useAppMessage()
  return <ProductTooltip tip={props.tip} label={message('shell.contextHelp')} />
}

export function ShellRegionIcon(props: { readonly region: ShellRegion; readonly active: boolean }) {
  const panelRect = () => props.region === 'left'
    ? { x: 2, y: 2, width: 5, height: 16 }
    : props.region === 'right'
      ? { x: 17, y: 2, width: 5, height: 16 }
      : { x: 2, y: 13, width: 20, height: 5 }
  return (
    <svg class="shell-region-icon" viewBox="0 0 24 20" aria-hidden="true">
      <rect class="shell-region-icon-frame" x="2" y="2" width="20" height="16" rx="1.5" />
      <rect
        class="shell-region-icon-panel"
        data-region={props.region}
        data-active={props.active ? 'true' : 'false'}
        {...panelRect()}
      />
      <Show when={props.region === 'left'}><path d="M7 2v16" /></Show>
      <Show when={props.region === 'right'}><path d="M17 2v16" /></Show>
      <Show when={props.region === 'bottom'}><path d="M2 13h20" /></Show>
    </svg>
  )
}

export function ActivityBarButton(props: {
  readonly icon?: Component | undefined
  readonly label: string
  readonly accessibleName: string
  readonly tooltip: string
  readonly tooltipShortcut?: string | undefined
  readonly pressed: boolean | undefined
  readonly panelId?: string | undefined
  readonly testId?: string | undefined
  readonly class?: string | undefined
  readonly onActivate: () => void
}) {
  const tooltip = () => props.tooltip !== props.label
    ? `${props.label}\n${props.tooltip}`
    : props.tooltip
  return (
    <button
      class={`sidebar-button${props.class ? ` ${props.class}` : ''}`}
      data-testid={props.testId}
      data-panel-toggle={props.panelId}
      data-tooltip-label={tooltip()}
      data-tooltip-shortcut={props.tooltipShortcut}
      data-tooltip-immediate="true"
      aria-label={props.accessibleName === props.label ? props.label : `${props.label}: ${props.accessibleName}`}
      aria-pressed={props.pressed}
      onClick={props.onActivate}
    >
      <span class="sidebar-button-icon" aria-hidden="true"><Icon icon={props.icon ?? PanelLeft} /></span>
    </button>
  )
}

/** Desktop supplies the platform after mounting its native window chrome. */
export function windowBarPlatform(frame: () => HTMLElement) {
  const [platform, setPlatform] = createSignal<string>()
  onMount(() => {
    const read = () => setPlatform(frame().querySelector<HTMLElement>('.dinkster-window-toolbar-host')?.dataset['platform'])
    read()
    const observer = new MutationObserver(read)
    observer.observe(frame(), { childList: true, subtree: true, attributes: true, attributeFilter: ['data-platform'] })
    onCleanup(() => observer.disconnect())
  })
  return platform
}

/**
 * The left icon bar: the logo when the caller gives one, the place buttons,
 * the account and Settings. The editor and the projects page draw the same
 * bar, so it stays in place when one view fades into the other.
 */
export function IconBar(props: {
  readonly hidden: boolean
  /** Draws the logo at the top of the bar; the caller decides when it belongs here. */
  readonly logo?: (() => JSX.Element) | undefined
  /** The bar's place buttons, as ActivityBarButtons. */
  readonly children: JSX.Element
  readonly account: JSX.Element
  readonly onSettings: () => void
}) {
  const message = useAppMessage()
  return (
    <nav class="left-sidebar" aria-label={message('shell.primaryNavigation')} data-tooltip-session="left-rail" hidden={props.hidden}>
      <Show when={props.logo}>{(logo) => <div class="sidebar-logo">{logo()()}</div>}</Show>
      <div class="sidebar-toggle-stack">
        <div class="sidebar-toggle-group" data-testid="dock-toggle-group">{props.children}</div>
      </div>
      <div class="sidebar-account">{props.account}</div>
      <ActivityBarButton
        icon={Settings}
        label={message('shell.panel.settings.title')}
        accessibleName={message('shell.panel.settings.title')}
        tooltip={message('shell.panel.settings.title')}
        tooltipShortcut="Ctrl+,"
        pressed={undefined}
        testId="settings-button"
        class="sidebar-settings-button"
        onActivate={props.onSettings}
      />
    </nav>
  )
}

/** A descriptor's live indicator, or nothing while it reports no attention. */
export const activePanelIndicator = (panel: PanelDescriptor): PanelIndicator | undefined => {
  const indicator = panel.indicator?.()
  return indicator !== undefined && indicator.count > 0 ? indicator : undefined
}

/**
 * The count/severity badge hosts render for a panel indicator. The count is
 * presentation only; the label carries the accessible text so screen readers
 * hear "3 problems, worst severity error" instead of a bare number.
 */
export function PanelIndicatorBadge(props: { readonly indicator: PanelIndicator }) {
  return (
    <span class="panel-indicator" data-severity={props.indicator.severity} data-testid="panel-indicator">
      <span aria-hidden="true">{props.indicator.count > 99 ? '99+' : props.indicator.count}</span>
      <span class="visually-hidden">{props.indicator.label}</span>
    </span>
  )
}

export const SHELL_RESIZE_KEYBOARD_STEP = 16

export function ShellResizeHandle(props: {
  readonly region: ShellRegion
  readonly label: string
  readonly value: number
  readonly min: number
  readonly max: number
  readonly testId: string
  readonly onPointerDown: (event: PointerEvent) => void
  readonly onResize: (value: number) => void
}) {
  const resizeFromKey = (event: KeyboardEvent): void => {
    const growKey = props.region === 'left' ? 'ArrowRight' : props.region === 'right' ? 'ArrowLeft' : 'ArrowUp'
    const shrinkKey = props.region === 'left' ? 'ArrowLeft' : props.region === 'right' ? 'ArrowRight' : 'ArrowDown'
    const next = event.key === 'Home'
      ? props.min
      : event.key === 'End'
        ? props.max
        : event.key === growKey
          ? Math.min(props.max, props.value + SHELL_RESIZE_KEYBOARD_STEP)
          : event.key === shrinkKey
            ? Math.max(props.min, props.value - SHELL_RESIZE_KEYBOARD_STEP)
            : undefined
    if (next === undefined) return
    event.preventDefault()
    props.onResize(next)
  }
  return (
    <div
      class={`${props.region === 'left' ? 'dock' : props.region === 'right' ? 'rail' : 'bottom'}-resize panel-resize-handle`}
      data-testid={props.testId}
      role="separator"
      tabindex="0"
      aria-label={props.label}
      aria-orientation={props.region === 'bottom' ? 'horizontal' : 'vertical'}
      aria-valuemin={props.min}
      aria-valuemax={props.max}
      aria-valuenow={props.value}
      onPointerMove={positionResizeGrip}
      onPointerDown={(event) => {
        if (event.button !== 0) return
        positionResizeGrip(event)
        event.currentTarget.setPointerCapture(event.pointerId)
        props.onPointerDown(event)
      }}
      onKeyDown={resizeFromKey}
    />
  )
}

/** One rendered section of a dock zone, addressed by its state index. */
export interface DockZoneSectionView {
  /** Index of this section in the zone's DockZoneState.sections. */
  readonly section: number
  /** Renderable panels in tab order (caller filters visibility). */
  readonly panels: readonly PanelDescriptor[]
  /** Always one of `panels` (caller repairs); undefined only when empty. */
  readonly activeId: string | undefined
}

/** Keyboard resize step for the section divider, as a share of the zone. */
export const DOCK_SECTION_SPLIT_STEP = 0.05

export function positionResizeGrip(event: PointerEvent & { currentTarget: HTMLDivElement }): void {
  const element = event.currentTarget
  const rect = element.getBoundingClientRect()
  const horizontal = element.getAttribute('aria-orientation') === 'horizontal'
  element.style.setProperty('--dinkster-resize-grip-position', `${horizontal ? event.clientX - rect.left : event.clientY - rect.top}px`)
}

/**
 * Draggable, keyboard-operable divider between a zone's two sections. The
 * separator reports the FIRST section's share as a percentage; arrow keys
 * along the zone's section axis, Home, and End adjust it in steps and the
 * pointer drags it continuously. The parent zone element provides the axis
 * extent the pointer position maps onto.
 */
function DockSectionDivider(props: {
  readonly zone: DockZoneId
  readonly zoneLabel: string
  readonly split: number
  readonly onSplitChange: (split: number) => void
}) {
  const message = useAppMessage()
  let divider!: HTMLDivElement
  const stacked = (): boolean => props.zone !== 'bottom'
  const fractionAt = (event: PointerEvent): number => {
    const rect = divider.parentElement!.getBoundingClientRect()
    return stacked()
      ? (event.clientY - rect.top) / Math.max(1, rect.height)
      : (event.clientX - rect.left) / Math.max(1, rect.width)
  }
  const beginDrag = (event: PointerEvent): void => {
    if (event.button !== 0) return
    event.preventDefault()
    divider.setPointerCapture(event.pointerId)
    const move = (next: PointerEvent): void => {
      if (next.pointerId === event.pointerId) props.onSplitChange(clampZoneSplit(fractionAt(next)))
    }
    const stop = (next: PointerEvent): void => {
      if (next.pointerId !== event.pointerId) return
      divider.removeEventListener('pointermove', move)
      divider.removeEventListener('pointerup', stop)
      divider.removeEventListener('pointercancel', stop)
    }
    divider.addEventListener('pointermove', move)
    divider.addEventListener('pointerup', stop)
    divider.addEventListener('pointercancel', stop)
  }
  const resizeFromKey = (event: KeyboardEvent): void => {
    const growKey = stacked() ? 'ArrowDown' : 'ArrowRight'
    const shrinkKey = stacked() ? 'ArrowUp' : 'ArrowLeft'
    const next = event.key === 'Home'
      ? MIN_ZONE_SPLIT
      : event.key === 'End'
        ? MAX_ZONE_SPLIT
        : event.key === growKey
          ? props.split + DOCK_SECTION_SPLIT_STEP
          : event.key === shrinkKey
            ? props.split - DOCK_SECTION_SPLIT_STEP
            : undefined
    if (next === undefined) return
    event.preventDefault()
    props.onSplitChange(clampZoneSplit(next))
  }
  return (
    <div
      ref={divider}
      class="dock-section-divider panel-resize-handle"
      data-testid={`dock-section-divider-${props.zone}`}
      role="separator"
      tabindex="0"
      aria-label={message('shell.chrome.resizeZoneSections', { zone: props.zoneLabel })}
      aria-orientation={stacked() ? 'horizontal' : 'vertical'}
      aria-valuemin={Math.round(MIN_ZONE_SPLIT * 100)}
      aria-valuemax={Math.round(MAX_ZONE_SPLIT * 100)}
      aria-valuenow={Math.round(props.split * 100)}
      onPointerMove={positionResizeGrip}
      onPointerDown={(event) => {
        positionResizeGrip(event)
        beginDrag(event)
      }}
      onKeyDown={resizeFromKey}
    />
  )
}

/**
 * One section's chrome: a tab row (ProductTabs, so the ARIA
 * tablist/roving-tabindex behavior is the shared primitive's), one visible
 * body, and a host-owned action cluster for the section's ACTIVE panel -
 * header action, plus the zone close on the first rendered section. Panels
 * render as placed tabs; bodies stay mounted while inactive (hidden by the
 * tab primitive) so panel state survives tab switches.
 */
function DockZoneSection(props: {
  readonly zone: DockZoneId
  readonly drag: PanelDragModel | undefined
  readonly onDragTabFit?: ((fit: PanelDragTabFit | undefined) => void) | undefined
  readonly label: string
  /** Index of this section in the zone's DockZoneState.sections. */
  readonly section: number
  readonly panels: readonly PanelDescriptor[]
  readonly activeId: string | undefined
  /** This section's share of the zone axis; undefined when it is alone. */
  readonly share: number | undefined
  readonly showClose: boolean
  readonly titleOnly: boolean
  readonly closeLabel: string
  readonly menuOpen: () => boolean
  readonly onActivate: (id: string) => void
  readonly onRequestClose: () => void
}) {
  const message = useAppMessage()
  // Tabs scrolled wholly or partly outside the strip's visible width.
  const [clippedTabIds, setClippedTabIds] = createSignal<ReadonlySet<string>>(new Set())
  // Tab entries cache per descriptor so a registry tick re-maps the array
  // without recreating entries, keeping panel bodies mounted across updates.
  // Each entry lives in its own root parented to the section (not to the
  // reactive computation that happened to first render it), so a body
  // created after a panel returns from floating/window placement is not
  // disposed - and its reactivity frozen - by the next tab-list update.
  // Eviction disposes the root so a departed body releases its
  // subscriptions instead of leaking.
  const owner = getOwner()
  const pages = createPanelPages()
  const entries = new Map<PanelDescriptor, { readonly tab: ProductTab; readonly dispose: () => void }>()
  onCleanup(() => {
    for (const entry of entries.values()) entry.dispose()
    entries.clear()
  })
  const tabs = (): ProductTab[] => {
    const current = new Set(props.panels)
    for (const [key, entry] of entries) {
      if (current.has(key)) continue
      entry.dispose()
      entries.delete(key)
      pages.show(key.id, undefined)
    }
    return props.panels.map((panel) => {
      let entry = entries.get(panel)
      if (!entry) {
        entry = createRoot((dispose) => ({
          dispose,
          tab: {
            id: panel.id,
            // The title tooltip is suppressed while the placement menu is open
            // so it cannot overlap the menu (the menu opens at the tab).
            label: <span class="tab-title" data-tooltip-label={props.menuOpen() ? undefined : panel.title}>
              <span class="tab-title-text">{panel.title}</span>
              <Show when={activePanelIndicator(panel)} keyed>{(indicator) => <PanelIndicatorBadge indicator={indicator} />}</Show>
            </span>,
            panel: panel.component({
              placement: zonePlacement(props.zone),
              requestClose: props.onRequestClose,
              showPage: (page) => pages.show(panel.id, page),
            }),
          },
        }), owner)
        entries.set(panel, entry)
      }
      return entry.tab
    })
  }
  const active = (): PanelDescriptor | undefined => props.panels.find((panel) => panel.id === props.activeId)

  // Every tab stays in the strip, which scrolls sideways when they do not all
  // fit; the menu then lists every tab.
  const tabsClipped = (): boolean => clippedTabIds().size > 0
  // A clipped tab's indicator would otherwise be out of sight; surface the
  // aggregate on the all-tabs trigger so attention stays discoverable.
  const clippedIndicator = (): PanelIndicator | undefined =>
    aggregatePanelIndicators(
      props.panels
        .filter((panel) => clippedTabIds().has(panel.id))
        .map((panel) => panel.indicator?.()),
    )
  const [overflowOpen, setOverflowOpen] = createSignal(false)
  let root!: HTMLDivElement
  let overflowRoot: HTMLDivElement | undefined
  let overflowButton: HTMLButtonElement | undefined
  const [slotReserved, setSlotReserved] = createSignal(false)
  const tablistOf = (): HTMLElement | null => root.querySelector<HTMLElement>('[role="tablist"]')
  // Rendered tabs, skipping the dragged one, which takes no space.
  const renderedTabs = (tablist: HTMLElement): HTMLElement[] =>
    Array.from(tablist.querySelectorAll<HTMLElement>('[role="tab"]')).filter((tab) => tab.dataset['dragged'] !== 'true')
  // The strip's scroll bar is drawn over its own bottom edge rather than
  // taking height, so the panel body stays put whether tabs are cut or not.
  let scrollBar: HTMLDivElement | undefined
  let scrollThumb: HTMLDivElement | undefined
  const [rowScrolls, setRowScrolls] = createSignal(false)
  const thumbGeometry = (tablist: HTMLElement): { readonly width: number; readonly travel: number } => {
    const minimum = scrollThumb === undefined ? 0 : Number.parseFloat(getComputedStyle(scrollThumb).minWidth) || 0
    const width = Math.max(minimum, tablist.clientWidth * tablist.clientWidth / tablist.scrollWidth)
    return { width, travel: Math.max(0, tablist.clientWidth - width) }
  }
  const placeScrollBar = (tablist: HTMLElement | null): void => {
    const scrolls = tablist !== null && !props.titleOnly && tablist.scrollWidth > tablist.clientWidth + 0.5
    setRowScrolls(scrolls)
    if (!scrolls || scrollBar === undefined || scrollThumb === undefined) return
    // Two pixels under the selected tab's underline; the thumb's own clear
    // border keeps three pixels between them.
    const underline = tablist.offsetTop + tablist.clientTop + tablist.clientHeight
      - (Number.parseFloat(getComputedStyle(tablist).paddingBottom) || 0)
    scrollBar.style.left = `${tablist.offsetLeft + tablist.clientLeft}px`
    scrollBar.style.top = `${underline + 2}px`
    scrollBar.style.width = `${tablist.clientWidth}px`
    const { width, travel } = thumbGeometry(tablist)
    const maxScroll = tablist.scrollWidth - tablist.clientWidth
    scrollThumb.style.width = `${width}px`
    scrollThumb.style.left = `${maxScroll > 0 ? tablist.scrollLeft / maxScroll * travel : 0}px`
  }
  const dragThumb = (down: PointerEvent): void => {
    const tablist = tablistOf()
    if (down.button !== 0 || tablist === null || scrollThumb === undefined) return
    down.preventDefault()
    down.stopPropagation()
    const thumb = scrollThumb
    const startX = down.clientX
    const startScroll = tablist.scrollLeft
    const { travel } = thumbGeometry(tablist)
    const perPixel = travel > 0 ? (tablist.scrollWidth - tablist.clientWidth) / travel : 0
    thumb.setPointerCapture(down.pointerId)
    thumb.dataset['dragging'] = 'true'
    const move = (event: PointerEvent): void => {
      tablist.scrollLeft = startScroll + (event.clientX - startX) * perPixel
    }
    const end = (): void => {
      delete thumb.dataset['dragging']
      thumb.removeEventListener('pointermove', move)
      thumb.removeEventListener('pointerup', end)
      thumb.removeEventListener('pointercancel', end)
    }
    thumb.addEventListener('pointermove', move)
    thumb.addEventListener('pointerup', end)
    thumb.addEventListener('pointercancel', end)
  }
  const measureTabs = (): void => {
    const tablist = tablistOf()
    placeScrollBar(tablist)
    // A drag keeps the strip's chrome still so its snapshot geometry holds.
    if (props.drag?.started && !props.drag.rolledBack) return
    const next = new Set<string>()
    if (!props.titleOnly && tablist !== null) {
      const bounds = tablist.getBoundingClientRect()
      const left = bounds.left + tablist.clientLeft
      const right = left + tablist.clientWidth
      // A tab counts as out of view once its title or badge is cut; its
      // padding alone may be cut at an edge.
      for (const tab of renderedTabs(tablist)) {
        const rect = (tab.querySelector('.tab-title') ?? tab).getBoundingClientRect()
        if (rect.left < left - 0.5 || rect.right > right + 0.5) next.add(tab.dataset['tabId']!)
      }
    }
    const previous = clippedTabIds()
    if (previous.size !== next.size || [...previous].some((id) => !next.has(id))) setClippedTabIds(next)
  }
  // Slots for hit-testing a panel drag, measured before the drop slot parts
  // the strip so insertion follows the tabs the pointer is over.
  const dragTabFit = (): PanelDragTabFit | undefined => {
    const tablist = tablistOf()
    if (tablist === null) return undefined
    const bounds = tablist.getBoundingClientRect()
    const slots = renderedTabs(tablist).map((tab) => {
      const rect = tab.getBoundingClientRect()
      return { id: tab.dataset['tabId']!, rect: { left: rect.left, right: rect.right, top: bounds.top, bottom: bounds.bottom } }
    })
    return { zone: props.zone, section: props.section, slots }
  }
  const insideStrip = createMemo(() => {
    const drag = props.drag
    const target = drag?.preview?.target
    const strip = drag?.snapshot.zones[props.zone].sections.find((section) => section.section === props.section)?.tabStrip.rect
    return !props.titleOnly && drag?.started === true && !drag.rolledBack && drag.preview?.allowed === true
      && target?.kind !== 'floating' && target?.zone === props.zone && 'section' in target && target.section === props.section
      && strip !== undefined && drag.point.x >= strip.left && drag.point.x <= strip.right
      && drag.point.y >= strip.top && drag.point.y <= strip.bottom
  })
  // The slots measured on entering the strip; a wheel scroll during the drag
  // shifts them with the tabs, while revealing the drop slot does not, so the
  // slot cannot chase the pointer along the row.
  let reservedFit: PanelDragTabFit | undefined
  const shiftReservedFit = (delta: number): void => {
    if (reservedFit === undefined || delta === 0) return
    reservedFit = {
      ...reservedFit,
      slots: reservedFit.slots.map((slot) => ({ ...slot, rect: { ...slot.rect, left: slot.rect.left - delta, right: slot.rect.right - delta } })),
    }
    props.onDragTabFit?.(reservedFit)
  }
  createRenderEffect(on(insideStrip, (inside) => {
    if (inside) {
      reservedFit = dragTabFit()
      setSlotReserved(true)
      if (reservedFit !== undefined) props.onDragTabFit?.(reservedFit)
    } else if (slotReserved()) {
      reservedFit = undefined
      setSlotReserved(false)
      if (props.drag?.tabFit?.zone === props.zone && props.drag.tabFit.section === props.section) {
        props.onDragTabFit?.(undefined)
      }
    }
  }))
  onMount(() => {
    const tablist = tablistOf()
    if (tablist === null) return
    const wheel = (event: WheelEvent): void => {
      const before = tablist.scrollLeft
      scrollTabRow(event as WheelEvent & { readonly currentTarget: HTMLElement })
      shiftReservedFit(tablist.scrollLeft - before)
    }
    const scroll = (): void => measureTabs()
    tablist.addEventListener('wheel', wheel, { passive: false })
    tablist.addEventListener('scroll', scroll, { passive: true })
    onCleanup(() => {
      tablist.removeEventListener('wheel', wheel)
      tablist.removeEventListener('scroll', scroll)
    })
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(() => measureTabs())
    observer.observe(tablist)
    const contentObserver = new MutationObserver(() => measureTabs())
    contentObserver.observe(tablist, { childList: true, subtree: true, characterData: true })
    onCleanup(() => {
      observer.disconnect()
      contentObserver.disconnect()
    })
  })
  // Panel and active-tab changes can move tabs in or out of view without
  // resizing the strip itself, which the observer cannot see.
  createEffect(on([() => props.panels, () => props.activeId, () => props.titleOnly, () => props.drag?.started], () => queueMicrotask(measureTabs)))
  // When resizing clears clipping, the hidden menu must not stay logically
  // open, or the next clip would show it without user activation.
  createEffect(() => {
    if (!tabsClipped()) setOverflowOpen(false)
  })
  createEffect(() => {
    if (!overflowOpen()) return
    const dismissOutside = (event: PointerEvent): void => {
      if (!(event.target instanceof Node) || overflowRoot?.contains(event.target) !== true) setOverflowOpen(false)
    }
    const dismissEscape = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return
      setOverflowOpen(false)
      overflowButton?.focus()
    }
    document.addEventListener('pointerdown', dismissOutside)
    document.addEventListener('keydown', dismissEscape)
    onCleanup(() => {
      document.removeEventListener('pointerdown', dismissOutside)
      document.removeEventListener('keydown', dismissEscape)
    })
  })

  return (
    <div
      ref={root}
      class="dock-zone-section"
      data-panel-host
      onKeyDown={backOnEscape(() => pages.page(props.activeId), () => root)}
      data-testid={`dock-zone-section-${props.zone}-${props.section}`}
      data-section={props.section}
      style={props.share === undefined ? undefined : { flex: `${props.share} 1 0%` }}
    >
      <ProductTabs
        class={`dock-zone-tabs${props.titleOnly ? ' dock-zone-title-only' : ''}`}
        draggedId={props.drag?.started && !props.drag.rolledBack ? props.drag.panelId : undefined}
        dropSlot={(() => {
          const drag = props.drag
          const target = drag?.preview?.target
          if (!slotReserved() || !drag?.started || drag.rolledBack || props.titleOnly || drag.preview?.allowed !== true
            || target?.kind !== 'tab' || target.zone !== props.zone || target.section !== props.section) return undefined
          // The index counts the section's whole order, which can hold panels
          // without a rendered tab; the slot opens before the next rendered one.
          const order = (drag.snapshot.zones[props.zone].sectionOrders[props.section] ?? []).filter((id) => id !== drag.panelId)
          const rendered = new Set(props.panels.map((panel) => panel.id))
          return { beforeId: order.slice(target.index).find((id) => rendered.has(id)) }
        })()}
        ariaLabel={props.label}
        selectedId={props.activeId}
        onSelect={props.onActivate}
        tabs={tabs()}
        trailing={
          <div class="dock-zone-actions">
            <div ref={scrollBar} class="dock-zone-tab-scrollbar" data-testid="dock-zone-tab-scrollbar" aria-hidden="true" hidden={!rowScrolls()}>
              <div ref={scrollThumb} class="dock-zone-tab-scrollbar-thumb" onPointerDown={dragThumb} />
            </div>
            <Show when={props.titleOnly || pages.page(props.activeId) !== undefined}>
              <PanelHeading name={active()?.title ?? ''} page={pages.page(props.activeId)} compact={!props.titleOnly}
                title={(text, ref) => <h2 ref={ref} class="dock-title" tabindex={props.titleOnly ? 0 : -1} data-panel-title={props.titleOnly ? '' : undefined} data-tab-id={props.activeId}>
                  {text}
                  <Show when={props.titleOnly && active() && activePanelIndicator(active()!)} keyed>{(indicator) => <PanelIndicatorBadge indicator={indicator} />}</Show>
                </h2>} />
            </Show>
            <Show when={!props.titleOnly && tabsClipped()}>
              <div ref={overflowRoot} class="dock-zone-overflow">
                <button
                  ref={overflowButton}
                  class="shell-panel-header-action"
                  data-testid="dock-zone-overflow-button"
                  data-tooltip-label={overflowOpen() ? undefined : message('shell.chrome.allTabs')}
                  aria-label={clippedIndicator() === undefined
                    ? message('shell.chrome.allZoneTabs', { zone: props.label })
                    : message('shell.chrome.allZoneTabsWithIndicator', {
                        zone: props.label,
                        indicator: clippedIndicator()!.label,
                      })}
                  aria-haspopup="menu"
                  aria-expanded={overflowOpen()}
                  onClick={() => setOverflowOpen((open) => !open)}
                >
                  <Icon icon={ChevronDown} />
                  <Show when={clippedIndicator()} keyed>{(indicator) => <PanelIndicatorBadge indicator={indicator} />}</Show>
                </button>
                <Show when={overflowOpen()}>
                  <div class="lens-menu dock-zone-overflow-menu" data-testid="dock-zone-overflow-menu" role="menu" aria-label={message('shell.chrome.zoneTabs', { zone: props.label })}>
                    <For each={props.panels}>{(panel) => (
                      <button
                        role="menuitemradio"
                        aria-checked={panel.id === props.activeId}
                        onClick={() => {
                          props.onActivate(panel.id)
                          setOverflowOpen(false)
                        }}
                      >
                        <strong>{panel.title}</strong>
                        <Show when={activePanelIndicator(panel)} keyed>{(indicator) => <PanelIndicatorBadge indicator={indicator} />}</Show>
                      </button>
                    )}</For>
                  </div>
                </Show>
              </div>
            </Show>
            <Show when={active()?.headerAction} keyed>{(action) => (
              <button class="shell-panel-header-action" data-testid={action.testId} onClick={() => action.run()}>
                {action.label}
              </button>
            )}</Show>
            <Show when={props.showClose}>
              <button
                class="shell-panel-close"
                data-testid="dock-zone-close"
                aria-label={props.closeLabel}
                onClick={props.onRequestClose}
              >
                <Icon icon={X} />
              </button>
            </Show>
          </div>
        }
      />
    </div>
  )
}

/**
 * Shared chrome for a tabbed dock zone hosting one or two sections, each an
 * independently tabbed DockZoneSection, with a draggable and
 * keyboard-operable divider between two rendered sections. Placement moves
 * (float, new window) live in each tab's right-click context menu rather
 * than as always-visible chrome buttons; the menu is zone-owned so every
 * section's tabs offer the same actions.
 */
export function DockZoneHost(props: {
  readonly zone: DockZoneId
  readonly drag?: PanelDragModel | undefined
  readonly onDragTabFit?: ((fit: PanelDragTabFit | undefined) => void) | undefined
  readonly ariaLabel: string
  readonly titleOnly?: boolean
  /** Rendered sections in visual order (caller filters visibility). */
  readonly sections: readonly DockZoneSectionView[]
  /** First section's share of the zone axis when two sections render. */
  readonly split: number
  readonly onActivate: (id: string) => void
  readonly onSplitChange: (split: number) => void
  readonly onRequestClose: () => void
  readonly onOpenWindow?: ((id: string) => void) | undefined
  readonly onFloat?: ((id: string) => void) | undefined
}) {
  const message = useAppMessage()
  let zoneRoot!: HTMLElement
  const allPanels = (): readonly PanelDescriptor[] => props.sections.flatMap((section) => section.panels)
  // Rendered views placed at their STATE section index, with undefined at
  // indexes whose section currently has nothing visible. Rendering these
  // fixed slots (instead of the compressed rendered array) keeps a later
  // section's DOM alive while an earlier section hides and returns.
  const sectionSlots = (): readonly (DockZoneSectionView | undefined)[] => {
    const slots: (DockZoneSectionView | undefined)[] = []
    for (const view of props.sections) slots[view.section] = view
    return Array.from(slots, (view) => view)
  }
  const renderedCount = (): number => props.sections.length
  const firstRenderedSection = (): number | undefined => props.sections[0]?.section

  // Placement moves (float, new window) for one tab's panel, offered through
  // the shared styled context menu instead of always-visible chrome buttons.
  const [placementMenu, setPlacementMenu] = createSignal<{
    readonly panel: PanelDescriptor
    readonly x: number
    readonly y: number
  }>()
  const menuPresence = createProductMenuPresence(placementMenu)
  const placementMenuGroups = (panel: PanelDescriptor): readonly ResolvedMenuGroup[] => {
    const items: MenuItem[] = []
    if (props.onFloat !== undefined && panel.allowedPlacements.includes('floating')) {
      items.push({ id: 'panel.float', label: message('shell.chrome.float'), action: { kind: 'host', action: 'panel.float' } })
    }
    if (props.onOpenWindow !== undefined && panel.allowedPlacements.includes('window')) {
      items.push({ id: 'panel.openWindow', label: message('shell.chrome.moveToNewWindow'), action: { kind: 'host', action: 'panel.openWindow' } })
    }
    return items.length === 0 ? [] : [{ group: 'panel-placement', items }]
  }
  const openPlacementMenu = (event: MouseEvent): void => {
    if (!(event.target instanceof Element)) return
    // Only the zone's own tabs own this menu: panel bodies (and any tab
    // strips nested inside them) keep their own context-menu behavior, and
    // trailing header actions or all-tabs overflow entries keep the native
    // event rather than opening a menu for a panel the user did not click.
    if (event.target.closest('[role="tabpanel"]') !== null) return
    const tab = event.target.closest('[role="tab"], [data-panel-title]')
    if (tab === null) return
    const panel = allPanels().find((candidate) => candidate.id === tab.getAttribute('data-tab-id'))
    if (panel === undefined) return
    const groups = placementMenuGroups(panel)
    if (groups.length === 0) return
    event.preventDefault()
    // A keyboard-opened menu (context-menu key / Shift+F10) carries no
    // pointer position; anchor it to the tab it acts on instead.
    const keyboard = event.clientX === 0 && event.clientY === 0
    const anchor = keyboard ? tab.getBoundingClientRect() : undefined
    setPlacementMenu({
      panel,
      x: anchor === undefined ? event.clientX : anchor.left + 8,
      y: anchor === undefined ? event.clientY : anchor.bottom - 2,
    })
  }
  const focusPanelTab = (panelId: string): void => {
    const selector = props.titleOnly ? '[data-panel-title]' : '[role="tab"]'
    zoneRoot.querySelector<HTMLElement>(`${selector}[data-tab-id="${CSS.escape(panelId)}"]`)?.focus()
  }
  const invokePlacementMenu = (panel: PanelDescriptor, item: MenuActionItem): void => {
    setPlacementMenu(undefined)
    if (item.id === 'panel.float') props.onFloat?.(panel.id)
    else if (item.id === 'panel.openWindow') props.onOpenWindow?.(panel.id)
  }

  return (
    <section
      ref={zoneRoot}
      class="dock-zone"
      data-testid={`dock-zone-${props.zone}`}
      data-zone={props.zone}
      aria-label={props.ariaLabel}
      onContextMenu={openPlacementMenu}
    >
      {/* Index (not For): section views are recomputed objects, and keying
          by state index keeps a section's DOM alive across layout updates,
          including while the other section has nothing visible. */}
      <Index each={sectionSlots()}>{(slot, index) => (
        <Show when={slot() !== undefined}>
          <Show when={index > 0 && renderedCount() > 1}>
            <DockSectionDivider
              zone={props.zone}
              zoneLabel={props.ariaLabel}
              split={props.split}
              onSplitChange={props.onSplitChange}
            />
          </Show>
          <DockZoneSection
            zone={props.zone}
            drag={props.drag}
            onDragTabFit={props.onDragTabFit}
            label={renderedCount() < 2
              ? props.ariaLabel
              : message(`shell.chrome.section.${props.zone === 'bottom'
                ? index === 0 ? 'left' : 'right'
                : index === 0 ? 'upper' : 'lower'}`, { zone: props.ariaLabel })}
            section={index}
            panels={slot()?.panels ?? []}
            activeId={slot()?.activeId}
            share={renderedCount() < 2 ? undefined : index === 0 ? props.split : 1 - props.split}
            showClose={firstRenderedSection() === index}
            titleOnly={props.titleOnly === true}
            closeLabel={message('shell.chrome.closeZone', { zone: props.ariaLabel })}
            menuOpen={() => placementMenu() !== undefined}
            onActivate={props.onActivate}
            onRequestClose={props.onRequestClose}
          />
        </Show>
      )}</Index>
      <Show when={menuPresence.value()} keyed>{(menu) => (
        <ContextMenu
          menu={{ x: menu.x, y: menu.y, worldX: 0, worldY: 0, get groups() { return placementMenuGroups(menu.panel) } }}
          closing={menuPresence.closing()}
          onInvoke={(item) => invokePlacementMenu(menu.panel, item)}
          onClose={(reason) => {
            setPlacementMenu(undefined)
            if (reason === 'escape') focusPanelTab(menu.panel.id)
          }}
        />
      )}</Show>
    </section>
  )
}

export function FloatingPanelHost(props: {
  readonly panel: PanelDescriptor
  readonly index: number
  readonly onDock: () => void
  readonly onOpenWindow?: (() => void) | undefined
}) {
  const message = useAppMessage()
  let panelElement!: HTMLElement
  const [page, setPage] = createSignal<PanelPage>()
  const [position, setPosition] = createSignal({
    x: Math.max(8, Math.min(window.innerWidth - 368, window.innerWidth - 720 + props.index * 28)),
    y: Math.max(8, Math.min(window.innerHeight - 448, 204 + props.index * 28)),
  })
  let disposeDrag: (() => void) | undefined
  const beginDrag = (event: PointerEvent): void => {
    if (event.button !== 0 || (event.target as Element | null)?.closest('button')) return
    event.preventDefault()
    const start = position()
    const origin = { x: event.clientX, y: event.clientY }
    const move = (next: PointerEvent): void => {
      setPosition({
        x: Math.max(8, Math.min(window.innerWidth - 360, start.x + next.clientX - origin.x)),
        y: Math.max(8, Math.min(window.innerHeight - 80, start.y + next.clientY - origin.y)),
      })
    }
    const stop = (): void => {
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', stop)
      window.removeEventListener('pointercancel', stop)
      disposeDrag = undefined
    }
    disposeDrag?.()
    disposeDrag = stop
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', stop)
    window.addEventListener('pointercancel', stop)
  }
  onCleanup(() => disposeDrag?.())
  // Placement moves (dock, new window) live in the header's context menu;
  // Dock stays as the one always-visible chrome action.
  const [placementMenu, setPlacementMenu] = createSignal<{
    readonly x: number
    readonly y: number
  }>()
  const menuPresence = createProductMenuPresence(placementMenu)
  let dockButton: HTMLButtonElement | undefined
  const placementMenuGroups = (): readonly ResolvedMenuGroup[] => {
    const items: MenuItem[] = [
      { id: 'panel.dock', label: message('shell.chrome.dock'), action: { kind: 'host', action: 'panel.dock' } },
    ]
    if (props.onOpenWindow !== undefined) {
      items.push({ id: 'panel.openWindow', label: message('shell.chrome.moveToNewWindow'), action: { kind: 'host', action: 'panel.openWindow' } })
    }
    return [{ group: 'panel-placement', items }]
  }
  const openPlacementMenu = (event: MouseEvent): void => {
    event.preventDefault()
    // The menu must not open over a panel still moving with the pointer.
    disposeDrag?.()
    // A keyboard-opened menu (context-menu key / Shift+F10 on a focused
    // header button) carries no pointer position; anchor it to the header.
    const keyboard = event.clientX === 0 && event.clientY === 0
    const anchor = keyboard ? (event.currentTarget as Element).getBoundingClientRect() : undefined
    setPlacementMenu({
      x: anchor === undefined ? event.clientX : anchor.left + 8,
      y: anchor === undefined ? event.clientY : anchor.bottom - 2,
    })
  }
  const invokePlacementMenu = (item: MenuActionItem): void => {
    setPlacementMenu(undefined)
    if (item.id === 'panel.dock') props.onDock()
    else if (item.id === 'panel.openWindow') props.onOpenWindow?.()
  }
  return (
    <section
      ref={panelElement}
      data-panel-host
      onKeyDown={backOnEscape(page, () => panelElement)}
      class="floating-panel-window"
      classList={{ 'floating-panel-menu-open': placementMenu() !== undefined }}
      data-testid="floating-panel"
      data-panel={props.panel.id}
      style={{ left: `${position().x}px`, top: `${position().y}px` }}
    >
      <header class="floating-panel-header" onPointerDown={beginDrag} onContextMenu={openPlacementMenu}>
        <PanelHeading name={props.panel.title} page={page()} title={(text, ref) => <h2 ref={ref} tabindex="-1" data-panel-title>
          {text}
          <Show when={activePanelIndicator(props.panel)} keyed>
            {(indicator) => <PanelIndicatorBadge indicator={indicator} />}
          </Show>
        </h2>} />
        <button ref={dockButton} class="shell-panel-header-action" onClick={props.onDock}>{message('shell.chrome.dock')}</button>
      </header>
      <div class="floating-panel-content">
        {props.panel.component({ placement: 'floating', requestClose: props.onDock, showPage: setPage })}
      </div>
      <ProductResizeHandle target={() => panelElement} label={message('common.resize', { label: props.panel.title })} />
      <Show when={menuPresence.value()} keyed>{(menu) => (
        <ContextMenu
          menu={{ x: menu.x, y: menu.y, worldX: 0, worldY: 0, get groups() { return placementMenuGroups() } }}
          closing={menuPresence.closing()}
          onInvoke={invokePlacementMenu}
          onClose={(reason) => {
            setPlacementMenu(undefined)
            if (reason === 'escape') dockButton?.focus()
          }}
        />
      )}</Show>
    </section>
  )
}
