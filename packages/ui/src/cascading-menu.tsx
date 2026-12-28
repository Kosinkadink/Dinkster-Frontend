/**
 * Registry-resolved context-menu presentation. The host owns open policy and
 * invocation; this component owns cascading panels, focus, keyboard movement,
 * and viewport-aware placement. A keyed host mount resets all per-open state.
 */

import { createEffect, createMemo, createSignal, For, Index, onCleanup, onMount, Show } from 'solid-js'
import { Dynamic } from 'solid-js/web'
import { cardinalityOf, semanticDesignTokens, type MenuActionItem, type MenuItem, type MenuSubmenuItem } from '@dinkster/core'
import { ArrowLeftRight, Ban, Check, CirclePlay, Copy, CopyPlus, Eye, FolderOpen, Group, Icon as LucideBaseIcon, Maximize2, Minimize2, Palette, Pencil, Repeat, SlidersHorizontal, SquareDashed, Trash2, Ungroup, VolumeX, type IconNode, type LucideIcon } from 'lucide-solid'
import { defaultTokens, presentedType, SUBGRAPH_ICON } from '@dinkster/canvas'
import { BlueprintIcon, ProductSearchTypeLabel } from './search.js'
import { ProductRepeatChoiceLabel } from './canvas-list.js'
import { createProductMenuPresence } from './motion.js'
import { ProductScrollbar } from './scroll.js'
import { placeFloatingSurface, type FloatingSurfacePlacement } from '@dinkster/core/floating-surface'
import { ProductShortcut } from './shortcut.js'
import Monitor from 'lucide-solid/icons/monitor'
import Server from 'lucide-solid/icons/server'

type MenuEntries = readonly { readonly item: MenuItem; readonly sep: boolean }[]

interface PanelPosition {
  readonly x: number
  readonly y: number
  readonly maxWidth: number
  readonly maxHeight: number
}

interface MenuPanel {
  readonly entries: MenuEntries
  readonly parentId?: string
  readonly ownerIndex?: number
}

interface RectLike {
  readonly left: number
  readonly top: number
  readonly right: number
}

const MENU_MARGIN = semanticDesignTokens.space[8]
const SUBMENU_GAP = semanticDesignTokens.space[4]

const Subgraph: LucideIcon = (props) => <LucideBaseIcon {...props} iconNode={SUBGRAPH_ICON as IconNode} />

const MENU_ICONS: Readonly<Record<string, LucideIcon>> = {
  monitor: Monitor,
  server: Server,
  'arrow-left-right': ArrowLeftRight,
  ban: Ban,
  blueprint: BlueprintIcon,
  'circle-play': CirclePlay,
  copy: Copy,
  'copy-plus': CopyPlus,
  eye: Eye,
  'folder-open': FolderOpen,
  group: Group,
  'maximize-2': Maximize2,
  'minimize-2': Minimize2,
  palette: Palette,
  pencil: Pencil,
  repeat: Repeat,
  'sliders-horizontal': SlidersHorizontal,
  'square-dashed': SquareDashed,
  subgraph: Subgraph,
  'trash-2': Trash2,
  ungroup: Ungroup,
  'volume-x': VolumeX,
}

const menuIcon = (item: MenuItem): LucideIcon | undefined =>
  item.icon === undefined ? undefined : MENU_ICONS[item.icon]

export function menuStep(flat: MenuEntries, from: number, delta: -1 | 1): number {
  for (let index = from + delta; index >= 0 && index < flat.length; index += delta) {
    if (flat[index]?.item.disabled !== true) return index
  }
  return from
}

export const menuHasChildren = (item: MenuItem): item is MenuSubmenuItem =>
  item.disabled !== true && item.children !== undefined && item.children.length > 0

export const menuInvokable = (item: MenuItem): item is MenuActionItem =>
  item.disabled !== true && item.action !== undefined

const firstEnabled = (entries: MenuEntries): number => {
  const found = entries.findIndex((entry) => entry.item.disabled !== true)
  return Math.max(0, found)
}

const intrinsicPanelHeight = (element: HTMLElement): number => {
  const style = getComputedStyle(element)
  return element.scrollHeight
    + (Number.parseFloat(style.borderTopWidth) || 0)
    + (Number.parseFloat(style.borderBottomWidth) || 0)
}

const placeRootPanel = (
  panel: { readonly width: number; readonly height: number },
  anchor: { readonly x: number; readonly y: number },
  bounds: { readonly width: number; readonly height: number },
): FloatingSurfacePlacement =>
  placeFloatingSurface({
    surface: panel,
    anchor: { left: anchor.x, top: anchor.y, right: anchor.x, bottom: anchor.y },
    bounds: { left: 0, top: 0, right: bounds.width, bottom: bounds.height },
    direction: 'point',
    margin: MENU_MARGIN,
    gap: 0,
  })

export function rootPanelPosition(
  panel: { readonly width: number; readonly height: number },
  anchor: { readonly x: number; readonly y: number },
  bounds: { readonly width: number; readonly height: number },
): { readonly x: number; readonly y: number } {
  const position = placeRootPanel(panel, anchor, bounds)
  return { x: position.left, y: position.top }
}

/** Place one child panel beside its parent row, flipping left when needed. */
const placeSubmenuPanel = (
  panel: { readonly width: number; readonly height: number },
  parent: RectLike,
  bounds: { readonly width: number; readonly height: number },
): FloatingSurfacePlacement =>
  placeFloatingSurface({
    surface: panel,
    anchor: { ...parent, bottom: parent.top },
    bounds: { left: 0, top: 0, right: bounds.width, bottom: bounds.height },
    direction: 'inline',
    margin: MENU_MARGIN,
    gap: SUBMENU_GAP,
  })

export function submenuPanelPosition(
  panel: { readonly width: number; readonly height: number },
  parent: RectLike,
  bounds: { readonly width: number; readonly height: number },
): { readonly x: number; readonly y: number } {
  const position = placeSubmenuPanel(panel, parent, bounds)
  return { x: position.left, y: position.top }
}

export function ProductCascadingMenu(props: {
  /** The host's keyed Show remounts this component per open; entries may relabel reactively. */
  entries: MenuEntries
  anchor: { readonly x: number; readonly y: number }
  /** Invoke a terminal item; the host closes and routes its command/action. */
  onInvoke: (item: MenuActionItem) => void
  onClose: (reason?: 'escape' | 'focusout') => void
  closing?: boolean
}) {
  const rootEntries = createMemo(() => props.entries)
  const [openPath, setOpenPath] = createSignal<readonly MenuSubmenuItem[]>([])
  const [indices, setIndices] = createSignal<readonly number[]>([firstEnabled(rootEntries())])
  const [activeDepth, setActiveDepth] = createSignal(0)
  const [positions, setPositions] = createSignal<readonly PanelPosition[]>([
    { x: props.anchor.x, y: props.anchor.y, maxWidth: 180, maxHeight: Number.POSITIVE_INFINITY },
  ])
  let focusRoot!: HTMLDivElement
  const panelElements = new Map<number, HTMLDivElement>()
  const itemElements = new Map<string, HTMLDivElement>()
  const rootPanel: MenuPanel = { get entries() { return rootEntries() } }

  // Keep an open submenu on the corresponding items when reactive root
  // groups replace their descriptors, such as after a locale change.
  createEffect(() => {
    let entries = rootEntries()
    setOpenPath((current) => {
      const next: MenuSubmenuItem[] = []
      for (const prior of current) {
        const item = entries.find((entry) => entry.item.id === prior.id)?.item
        if (item === undefined || !menuHasChildren(item)) break
        next.push(item)
        entries = item.children.map((child) => ({ item: child, sep: false }))
      }
      return next.length === current.length && next.every((item, index) => item === current[index])
        ? current
        : next
    })
  })

  // Reuse panels while the same submenu path remains open. Their getters read
  // replacement descriptors without remounting panel DOM or losing scroll.
  const panels = createMemo<readonly MenuPanel[]>((previous) => {
    const next: MenuPanel[] = [rootPanel]
    for (const [index, item] of openPath().entries()) {
      const prior = previous[index + 1]
      const owner = next[index]!
      if (prior?.parentId === item.id) {
        next.push(prior)
      } else {
        let parent = item
        let entries = item.children.map((child) => ({ item: child, sep: false }))
        next.push({
          parentId: item.id,
          get ownerIndex() {
            return owner.entries.findIndex((entry) => entry.item.id === item.id)
          },
          get entries() {
            const current = openPath()[index]
            if (current !== undefined && current !== parent) {
              parent = current
              entries = current.children.map((child) => ({ item: child, sep: false }))
            }
            return entries
          },
        })
      }
    }
    return next
  }, [])

  // Keep a slot alive long enough for its dismissed panel to finish painting.
  const [panelDepths, setPanelDepths] = createSignal([0])
  createEffect(() => {
    const count = panels().length
    setPanelDepths((current) => count > current.length
      ? Array.from({ length: count }, (_, depth) => depth)
      : current)
  })

  const panelPosition = (depth: number): PanelPosition =>
    positions()[depth] ?? { x: props.anchor.x, y: props.anchor.y, maxWidth: 180, maxHeight: Number.POSITIVE_INFINITY }

  const setIndex = (depth: number, index: number): void => {
    setIndices((current) => {
      const next = [...current]
      next[depth] = index
      return next
    })
  }

  const closeAfter = (depth: number): void => {
    setOpenPath((current) => current.length > depth ? current.slice(0, depth) : current)
    setIndices((current) => current.length > depth + 1 ? current.slice(0, depth + 1) : current)
  }

  const openChildren = (depth: number, item: MenuItem, index: number, enter = false): boolean => {
    setIndex(depth, index)
    if (!menuHasChildren(item)) {
      closeAfter(depth)
      return false
    }
    const alreadyOpen = openPath()[depth] === item && openPath().length === depth + 1
    if (!alreadyOpen) {
      setOpenPath((current) => [...current.slice(0, depth), item])
      setIndices((current) => [...current.slice(0, depth + 1), firstEnabled(item.children.map((child) => ({ item: child, sep: false })))])
    }
    if (enter) setActiveDepth(depth + 1)
    return true
  }

  const positionPanels = (): void => {
    const rootElement = panelElements.get(0)
    if (!rootElement) return
    const fixed = getComputedStyle(rootElement).position === 'fixed'
    const offsetParent = fixed ? undefined : rootElement.offsetParent as HTMLElement | null
    const bounds = fixed
      ? { width: window.innerWidth, height: window.innerHeight }
      : { width: offsetParent?.clientWidth ?? window.innerWidth, height: offsetParent?.clientHeight ?? window.innerHeight }
    const next: PanelPosition[] = []
    const rootPosition = placeRootPanel(
      { width: rootElement.offsetWidth, height: intrinsicPanelHeight(rootElement) },
      props.anchor,
      bounds,
    )
    next.push({ x: rootPosition.left, y: rootPosition.top, maxWidth: rootPosition.maxWidth, maxHeight: rootPosition.maxHeight })
    for (let depth = 1; depth < panels().length; depth += 1) {
      const panel = panelElements.get(depth)
      const parentPanel = panelElements.get(depth - 1)
      const parentIndex = panels()[depth]?.ownerIndex ?? 0
      const parent = itemElements.get(`${depth - 1}:${parentIndex}`)
      if (!panel || !parent || !parentPanel) continue
      // Layout coordinates exclude the parent's arrival scale and translation.
      const left = parentPanel.offsetLeft + parentPanel.clientLeft + parent.offsetLeft - parentPanel.scrollLeft
      const top = parentPanel.offsetTop + parentPanel.clientTop + parent.offsetTop - parentPanel.scrollTop
      // Align the first child row, not the panel's border, before viewport clamping.
      const inset = panel.clientTop + Number.parseFloat(getComputedStyle(panel).paddingTop)
      const parentRect = { left, top: top - inset, right: left + parent.offsetWidth }
      const placed = placeSubmenuPanel(
        { width: panel.offsetWidth, height: intrinsicPanelHeight(panel) },
        parentRect,
        bounds,
      )
      next[depth] = { x: placed.left, y: placed.top, maxWidth: placed.maxWidth, maxHeight: placed.maxHeight }
    }
    const current = positions()
    const changed = next.length !== current.length || next.some((position, index) => {
      const before = current[index]
      return before?.x !== position.x || before.y !== position.y || before.maxWidth !== position.maxWidth ||
        before.maxHeight !== position.maxHeight
    })
    if (changed) {
      setPositions(next)
      // Descendants above were measured from the currently rendered ancestor
      // positions. Re-measure once those new positions reach the DOM.
      queueMicrotask(positionPanels)
    }
  }

  const schedulePosition = (): void => queueMicrotask(positionPanels)

  createEffect(() => {
    openPath()
    indices()
    schedulePosition()
  })

  onMount(() => {
    schedulePosition()
    const reposition = (): void => schedulePosition()
    window.addEventListener('resize', reposition)
    queueMicrotask(() => { if (!props.closing) focusRoot?.focus() })
    onCleanup(() => window.removeEventListener('resize', reposition))
  })

  const invokeOrOpen = (depth: number, item: MenuItem, index: number): void => {
    if (openChildren(depth, item, index, true)) return
    if (menuInvokable(item)) props.onInvoke(item)
  }

  const onMenuKeyDown = (event: KeyboardEvent): void => {
    const depth = Math.min(activeDepth(), panels().length - 1)
    const entries = panels()[depth]?.entries ?? []
    const index = Math.min(indices()[depth] ?? 0, Math.max(0, entries.length - 1))
    const entry = entries[index]
    if (event.key === 'Escape') {
      event.preventDefault()
      props.onClose('escape')
    } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      setIndex(depth, menuStep(entries, index, event.key === 'ArrowDown' ? 1 : -1))
    } else if (event.key === 'Home' || event.key === 'End') {
      event.preventDefault()
      const ordered = event.key === 'Home' ? entries : [...entries].reverse()
      const enabled = ordered.findIndex((candidate) => candidate.item.disabled !== true)
      if (enabled >= 0) setIndex(depth, event.key === 'Home' ? enabled : entries.length - 1 - enabled)
    } else if (event.key === 'ArrowRight' && entry) {
      if (openChildren(depth, entry.item, index, true)) event.preventDefault()
    } else if (event.key === 'ArrowLeft' && depth > 0) {
      event.preventDefault()
      closeAfter(depth - 1)
      setActiveDepth(depth - 1)
    } else if ((event.key === 'Enter' || event.key === ' ') && entry) {
      event.preventDefault()
      invokeOrOpen(depth, entry.item, index)
    }
  }

  const activeItemId = (): string => {
    const depth = Math.min(activeDepth(), panels().length - 1)
    return `context-menu-item-${depth}-${indices()[depth] ?? 0}`
  }

  return (
    <Show when={rootEntries().length > 0}>
    <div
      class="context-menu-cascade"
      data-closing={props.closing ? '' : undefined}
      inert={props.closing === true}
      aria-hidden={props.closing ? true : undefined}
      role="menu"
      tabindex="-1"
      aria-activedescendant={activeItemId()}
      ref={focusRoot}
      onKeyDown={onMenuKeyDown}
      onFocusOut={(event) => {
        if (props.closing) return
        if (!(event.relatedTarget instanceof Node) || !event.currentTarget.contains(event.relatedTarget)) {
          props.onClose('focusout')
        }
      }}
      onContextMenu={(event) => event.preventDefault()}
    >
      <For each={panelDepths()}>
        {(depth) => {
          const presence = createProductMenuPresence(() => panels()[depth])
          const position = createMemo((previous: PanelPosition) =>
            panels()[depth] ? panelPosition(depth) : previous, panelPosition(depth))
          return <Show when={presence.value()} keyed>{(panel) => {
          const parentIndex = panel.ownerIndex ?? 0
          // Each panel reserves trailing checks and leading icons independently,
          // so choosing an item never shifts its label or hides its icon.
          const checkColumn = panel.entries.some((entry) => entry.item.checked !== undefined)
          const iconColumn = panel.entries.some((entry) => menuIcon(entry.item) !== undefined || entry.item.colorSwatch !== undefined)
          let panelElement: HTMLDivElement | undefined
          createEffect(() => {
            const point = position()
            if (!panelElement) return
            panelElement.style.left = `${point.x}px`
            panelElement.style.top = `${point.y}px`
            panelElement.style.maxWidth = `${point.maxWidth}px`
            panelElement.style.maxHeight = Number.isFinite(point.maxHeight) ? `${point.maxHeight}px` : ''
          })
          onCleanup(() => {
            if (panelElement && panelElements.get(depth) === panelElement) panelElements.delete(depth)
          })
          return (
            <div
              class={depth > 0 ? 'context-menu floating-surface context-submenu' : 'context-menu floating-surface'}
              data-closing={presence.closing() ? '' : undefined}
              inert={presence.closing()}
              aria-hidden={presence.closing() || undefined}
              data-testid={depth === 0 ? 'context-menu' : 'context-submenu'}
              data-menu-depth={depth}
              id={`context-menu-panel-${depth}`}
              role={depth === 0 ? 'presentation' : 'group'}
              aria-labelledby={depth > 0 ? `context-menu-item-${depth - 1}-${parentIndex}` : undefined}
              ref={(element) => {
                panelElement = element
                panelElements.set(depth, element)
                schedulePosition()
              }}
              onScroll={schedulePosition}
            >
              <Index each={panel.entries}>
                {(entry, index) => {
                  const hasChildren = () => menuHasChildren(entry().item)
                  const itemKey = `${depth}:${index}`
                  let itemElement: HTMLDivElement | undefined
                  onCleanup(() => {
                    if (itemElement && itemElements.get(itemKey) === itemElement) itemElements.delete(itemKey)
                  })
                  return (
                    <>
                      <Show when={entry().sep}>
                        <div class="menu-separator" role="separator" />
                      </Show>
                      <div
                        class="menu-item"
                        data-active={index === indices()[depth] ? '' : undefined}
                        data-checked={entry().item.checked === true ? '' : undefined}
                        data-disabled={entry().item.disabled === true ? '' : undefined}
                        data-testid="context-menu-item"
                        data-item-id={entry().item.id}
                        data-role={entry().item.intent}
                        id={`context-menu-item-${depth}-${index}`}
                        role="menuitem"
                        aria-disabled={entry().item.disabled === true}
                        aria-description={entry().item.disabled ? entry().item.disabledReason : undefined}
                        data-tooltip-label={entry().item.disabled === true ? entry().item.disabledReason : undefined}
                        aria-haspopup={entry().item.children !== undefined ? 'menu' : undefined}
                        aria-expanded={hasChildren() ? openPath()[depth] === entry().item : undefined}
                        aria-controls={hasChildren() && openPath()[depth] === entry().item
                          ? `context-menu-panel-${depth + 1}`
                          : undefined}
                        ref={(element) => {
                          itemElement = element
                          itemElements.set(itemKey, element)
                        }}
                        onMouseDown={(event) => {
                          event.preventDefault()
                          invokeOrOpen(depth, entry().item, index)
                        }}
                        onMouseEnter={() => {
                          setActiveDepth(depth)
                          openChildren(depth, entry().item, index)
                        }}
                      >
                        <Show when={iconColumn}>
                          <span class="menu-icon" data-testid={menuIcon(entry().item) ? 'menu-icon' : undefined}>
                            <Show when={entry().item.colorSwatch}>{(color) =>
                              <svg class="menu-color-swatch" viewBox="0 0 14 14" aria-hidden="true">
                                <rect x="1" y="1" width="12" height="12" rx="2" fill={color()} />
                              </svg>
                            }</Show>
                            <Show when={menuIcon(entry().item)}>{(icon) => <Dynamic component={icon()} aria-hidden="true" size="1em" stroke-width={2} />}</Show>
                            <Show when={entry().item.icon === 'monitor' || entry().item.icon === 'server'}><span class="dinkster-connection-dot" aria-hidden="true" /></Show>
                          </span>
                        </Show>
                        <span class="menu-label">
                          <Show when={entry().item.repeatChoice} fallback={<Show when={entry().item.socketType} fallback={entry().item.label}>{(type) =>
                            <ProductSearchTypeLabel label={entry().item.label} direction="takes"
                              color={presentedType(defaultTokens, type()).color}
                              shape={cardinalityOf(type()) === 'list' ? 'diamond' : 'circle'} />
                          }</Show>}>{(choice) =>
                            <ProductRepeatChoiceLabel label={entry().item.label} value={choice().value}
                              color={presentedType(defaultTokens, choice().type).color}
                              shape={choice().value === 'element' || cardinalityOf(choice().type) !== 'list' &&
                                !['gather', 'compact', 'flatten'].includes(choice().value) ? 'circle' : 'diamond'} />
                          }</Show>
                          <Show when={entry().item.description}>
                            <span class="menu-description">{entry().item.description}</span>
                          </Show>
                        </span>
                        <Show when={entry().item.shortcut}>
                          <span class="menu-shortcut" data-testid="menu-shortcut"><ProductShortcut keys={entry().item.shortcut!} /></span>
                        </Show>
                        <Show when={entry().item.hint}>
                          <span class="menu-hint">{entry().item.hint}</span>
                        </Show>
                        <Show when={entry().item.children !== undefined}>
                          <span class="menu-submenu-caret" aria-hidden="true" />
                        </Show>
                        <Show when={checkColumn}>
                          <span class="menu-check" aria-hidden="true">
                            <Show when={entry().item.checked === true}><Check class="dinkster-canvas-list-check" /></Show>
                          </span>
                        </Show>
                      </div>
                    </>
                  )
                }}
              </Index>
              <ProductScrollbar inside />
            </div>
          )
          }}</Show>
        }}
      </For>
    </div>
    </Show>
  )
}
