import {
  Index,
  Match,
  Show,
  Switch,
  createEffect,
  createMemo,
  createSignal,
  createUniqueId,
  onCleanup,
  onMount,
  untrack,
  type JSX,
} from 'solid-js'
import type { LucideIcon } from 'lucide-solid'
import { render } from 'solid-js/web'
import Check from 'lucide-solid/icons/check'
import ChevronDown from 'lucide-solid/icons/chevron-down'
import ExternalLink from 'lucide-solid/icons/external-link'
import FolderOpen from 'lucide-solid/icons/folder-open'
import LayoutGrid from 'lucide-solid/icons/layout-grid'
import LogIn from 'lucide-solid/icons/log-in'
import LogOut from 'lucide-solid/icons/log-out'
import Plus from 'lucide-solid/icons/plus'
import User from 'lucide-solid/icons/user'
import { ProductIcon, ProductIconButton, ProductTextInput, type ProductRole } from './controls.js'
import { ProductStringsProvider, useProductStrings } from './strings.js'
import { ProductTooltip } from './tooltip.js'
import { ProductToast } from './messages.js'
import { visibleAnchor } from './anchor-visibility.js'
import { ProductShortcut } from './shortcut.js'
import { createProductMenuPresence } from './motion.js'
import { ProductScrollbar } from './scroll.js'
import { placeFloatingSurface } from '@dinkster/core/floating-surface'
import { placeButtonDropdown } from './dropdown-placement.js'
import tokens from '@dinkster/branding/components' with { type: 'json' }

/** A count that asks for attention, such as the problems in a panel. */
export interface ProductAttention {
  count: number
  tone: 'info' | 'warning' | 'problem'
  /** What the count means, read after the control's name. */
  label: string
}

export interface ProductMenuItem {
  label: string
  accessibleDescription?: string
  /** Non-interactive visible content; label still names the item. */
  labelContent?: JSX.Element
  description?: string
  descriptionMono?: boolean
  icon?: LucideIcon
  intent?: ProductRole
  disabled?: boolean
  /** Keep a disabled action in a stable menu without adding explanatory text. */
  showWhenDisabled?: boolean
  /** Keep an unavailable action visible and explain what prevents it. */
  disabledReason?: string
  checked?: boolean
  /** One choice in a mutually exclusive set; checked toggles remain independent. */
  selected?: boolean
  attention?: ProductAttention | undefined
  /** Shortcut keys rendered with the shared key chips at the row's end. */
  keys?: readonly string[] | undefined
  /** A second action at the row's end, shown on hover and keyboard focus. */
  rowAction?: { label: string; icon: LucideIcon; onSelect: () => void }
  /** Clipboard actions close immediately and report refusal at the surviving trigger. */
  copy?: boolean
  onSelect: () => unknown
}

/** A separator, or one muted line such as a list that could not be read. */
type MenuEntry = ProductMenuItem | 'separator' | { note: string }
const menuItem = (entry: MenuEntry) =>
  typeof entry === 'object' && 'onSelect' in entry ? entry : undefined
const menuNote = (entry: MenuEntry) =>
  typeof entry === 'object' && 'note' in entry ? entry.note : undefined

function Attention(props: { attention: ProductAttention }) {
  return (
    <span
      class="dinkster-attention"
      data-tone={props.attention.tone}
      aria-hidden="true"
    >
      {props.attention.count > 99 ? '99+' : props.attention.count}
    </span>
  )
}

interface MenuIdentity {
  name: string
  email: string
}

function Menu(props: {
  triggerName: string
  menuName: string
  contextMenu?: boolean
  onActivate?: (() => void) | undefined
  items: readonly MenuEntry[]
  identity: MenuIdentity | undefined
  account?: boolean
  /** Drawn for a side bar: the menu opens beside the trigger, upward from its bottom. */
  rail?: boolean | undefined
  project?: boolean
  iconOnly?: boolean | undefined
  triggerIcon?: LucideIcon | undefined
  triggerTestId?: string | undefined
  menuTestId?: string | undefined
  triggerBadge?: JSX.Element
  windowAction?: boolean | undefined
  density?: 'panel' | undefined
  disabled?: boolean | undefined
  fill?: 'quiet' | undefined
  intent?: ProductRole | undefined
  align?: 'start' | 'end' | undefined
  /** Match this container's width without extending below it. */
  fitTo?: (() => HTMLElement | undefined) | undefined
  /** Keep the menu inside this container without matching its width. */
  bounds?: (() => HTMLElement | undefined) | undefined
  busy?: boolean
  title?: string | undefined
  heading?: string | undefined
  ref?: ((control: { open: () => void }) => void) | undefined
  attention?: ProductAttention | undefined
  filter?: { label: string; placeholder?: string } | undefined
  onTrigger?: (() => void) | undefined
  onOpen?: (() => void) | undefined
  onClose?: (() => void) | undefined
  children: JSX.Element
}) {
  const strings = useProductStrings()
  const [open, setOpen] = createSignal(false)
  const presence = createProductMenuPresence(() => open() ? true : undefined)
  const [query, setQuery] = createSignal('')
  const [activeItem, setActiveItem] = createSignal<HTMLButtonElement>()
  const availableEntries = createMemo(() => {
    const entries: MenuEntry[] = []
    let separator = false
    for (const entry of props.items) {
      if (entry === 'separator') {
        separator = entries.length > 0
        continue
      }
      if (menuItem(entry)?.disabled === true && !menuItem(entry)?.disabledReason && !menuItem(entry)?.showWhenDisabled) continue
      if (separator) entries.push('separator')
      entries.push(entry)
      separator = false
    }
    return entries
  })
  const entries = createMemo(() => {
    const search = props.filter ? query().trim().toLocaleLowerCase() : ''
    return search
      ? availableEntries().filter((entry) => {
        const item = menuItem(entry)
        return item !== undefined && [item.label, item.accessibleDescription ?? '']
          .some((text) => text.toLocaleLowerCase().includes(search))
      })
      : availableEntries()
  })
  const id = createUniqueId()
  let root!: HTMLDivElement
  let trigger!: HTMLButtonElement
  let menu!: HTMLDivElement
  let contextPoint: DOMRect | undefined
  let contextHost: Element | undefined
  let returnFocus: HTMLElement | undefined
  let filterInput: HTMLInputElement | undefined
  let placementObserver: ResizeObserver | undefined
  onCleanup(() => placementObserver?.disconnect())
  let dismissCopyFailure: (() => void) | undefined
  const select = (item: ProductMenuItem) => {
    close(true)
    if (!item.copy) { item.onSelect(); return }
    const anchor = props.contextMenu ? undefined : trigger
    const failed = () => {
      dismissCopyFailure?.()
      // The menu owner may have unmounted while the clipboard was pending.
      const host = document.createElement('div')
      host.className = 'dinkster-root'
      document.body.append(host)
      let dispose!: () => void
      let timer: ReturnType<typeof setTimeout> | undefined
      const dismiss = () => { clearTimeout(timer); dispose(); host.remove() }
      dismissCopyFailure = dismiss
      const atTrigger = anchor !== undefined && visibleAnchor(anchor) !== undefined
      dispose = render(() => <ProductStringsProvider strings={strings}>
        {atTrigger
          ? <ProductTooltip label={strings.copyFailed} tip={{ element: anchor, x: 0, y: 0, detailed: false, lines: [strings.copyFailed] }} />
          : <ProductToast notification={{ message: strings.copyFailed, tone: 'error' }} onDismiss={dismiss} />}
      </ProductStringsProvider>, host)
      if (atTrigger) timer = setTimeout(dismiss, 2000)
    }
    try { Promise.resolve(item.onSelect()).catch(failed) } catch { failed() }
  }
  const close = (restoreFocus = false) => {
    if (!open()) return
    placementObserver?.disconnect()
    setOpen(false)
    if (restoreFocus) (props.contextMenu ? returnFocus : trigger)?.focus()
  }
  createEffect(() => {
    props.busy
    props.disabled
    untrack(close)
  })
  const enabledItems = () => [
    ...menu.querySelectorAll<HTMLButtonElement>(
      '[role^="menuitem"]:not(:disabled)',
    ),
  ]
  let previousQuery: string | undefined
  createEffect(() => {
    entries()
    const activeQuery = open() && props.filter ? query() : undefined
    const preserve = activeQuery !== undefined && activeQuery === previousQuery
    previousQuery = activeQuery
    if (activeQuery !== undefined) queueMicrotask(() => {
      if (!open()) return
      const items = enabledItems()
      const active = preserve ? untrack(activeItem) : undefined
      const item = active !== undefined && items.includes(active) ? active : items[0]
      setActiveItem(item)
      // Retaining a keyboard choice must not undo manual scrolling.
      if (item && item !== active) revealItem(item)
    })
  })
  const revealItem = (item: HTMLButtonElement) => {
    const bounds = item.getBoundingClientRect()
    const menuTop = menu.getBoundingClientRect().top + menu.clientTop
    const top = filterInput?.parentElement?.getBoundingClientRect().bottom ?? menuTop
    const bottom = menuTop + menu.clientHeight
    // Reveal only inside the menu; scrolling its host would dismiss it.
    if (bounds.top < top) menu.scrollTop += bounds.top - top
    else if (bounds.bottom > bottom) menu.scrollTop += bounds.bottom - bottom
  }
  const focusInitialItem = (last: boolean) => {
    if (props.filter) {
      filterInput?.focus({ preventScroll: true })
      return
    }
    const items = enabledItems()
    const item = items[last ? items.length - 1 : 0]
    if (item) revealItem(item)
    ;(item ?? menu).focus({ preventScroll: true })
  }
  const show = (last = false) => {
    if (!availableEntries().some((entry) => menuItem(entry)) && !props.identity && !props.heading) return
    setQuery('')
    setOpen(true)
    props.onOpen?.()
    queueMicrotask(() => {
      if (!open()) return
      // Measure in the top layer so dock stacking and clipping cannot hide actions.
      menu.showPopover()
      const place = () => {
        // Placement uses viewport rectangles; CSS offsets are in the popover's own pixels.
        const zoom = menu.currentCSSZoom || 1
        const anchor = contextPoint ?? trigger.getBoundingClientRect()
        const container = (props.fitTo ?? props.bounds)?.()?.getBoundingClientRect()
        if (container && props.fitTo) {
          menu.style.width = `${container.width / zoom}px`
        } else if (container) {
          menu.style.maxWidth = `${container.width / zoom}px`
        }
        const surface = { width: menu.offsetWidth * zoom, height: menu.offsetHeight * zoom }
        const margin = container ? 0 : tokens.space[8]
        const bounds = {
          left: container?.left ?? 0,
          top: props.bounds ? container?.top ?? 0 : 0,
          right: container?.right ?? window.innerWidth,
          bottom: container?.bottom ?? window.innerHeight,
        }
        if (props.rail) {
          // Bottom edges align, so a menu near the window's bottom grows upward.
          const placement = placeFloatingSurface({
            surface,
            anchor: { ...anchor.toJSON(), top: anchor.bottom - surface.height },
            bounds,
            direction: 'inline',
            margin,
            gap: tokens.space[4],
          })
          menu.style.left = `${placement.left / zoom}px`
          menu.style.top = `${placement.top / zoom}px`
          menu.style.maxHeight = `${placement.maxHeight / zoom}px`
          return
        }
        // Explicit end alignment and triggers near the window's right edge
        // align right edges before the shared clamp applies.
        const fitsFromLeft =
          anchor.left + surface.width <= window.innerWidth - margin
        const placement = (contextPoint ? placeFloatingSurface : placeButtonDropdown.bind(null, trigger, menu))({
          surface,
          anchor: {
            left:
              props.align !== 'end' &&
              fitsFromLeft &&
              !(props.account && trigger.closest('[data-density="site"]'))
                ? container?.left ?? anchor.left
                : anchor.right - surface.width,
            top: anchor.top,
            right: anchor.right,
            bottom: anchor.bottom,
          },
          bounds,
          direction: 'block',
          margin,
          gap: tokens.space[4],
        })
        // Coordinates are measured geometry; all visual styling stays in the stylesheet.
        menu.style.left = `${placement.left / zoom}px`
        menu.style.top = `${placement.top / zoom}px`
        menu.style.maxHeight = `${placement.maxHeight / zoom}px`
      }
      place()
      // A newly visible scrollbar lane can change the menu's intrinsic width.
      placementObserver?.disconnect()
      placementObserver = new ResizeObserver(place)
      placementObserver.observe(menu, { box: props.bounds ? 'border-box' : 'content-box' })
      focusInitialItem(last)
    })
  }
  props.ref?.({ open: () => show() })
  const showContext = (x: number, y: number, host: Element) => {
    contextHost = host
    returnFocus = document.activeElement instanceof HTMLElement ? document.activeElement : undefined
    contextPoint = new DOMRect(x, y, 0, 0)
    show()
  }
  // Dismissal listeners exist only while the menu is open, so a page with
  // many menus does not run one handler per menu on every press.
  createEffect(() => {
    if (!open()) return
    const dismiss = () => close()
    const host = props.contextMenu ? contextHost! : trigger
    const opened = host.getBoundingClientRect()
    const scroll = (event: Event) => {
      if (menu?.contains(event.target as Node)) return
      const current = host.getBoundingClientRect()
      // A queued scroll from before opening does not move the menu's anchor.
      if (current.top !== opened.top || current.left !== opened.left) close()
    }
    const outside = (event: PointerEvent) => {
      if (!root.contains(event.target as Node)) close()
    }
    window.addEventListener('resize', dismiss)
    document.addEventListener('scroll', scroll, true)
    document.addEventListener('pointerdown', outside)
    onCleanup(() => {
      window.removeEventListener('resize', dismiss)
      document.removeEventListener('scroll', scroll, true)
      document.removeEventListener('pointerdown', outside)
      props.onClose?.()
    })
  })
  const triggerAttributes = {
    ref: (element: HTMLButtonElement) => { trigger = element },
    get disabled() { return props.disabled },
    get 'data-testid'() { return props.triggerTestId },
    get 'aria-haspopup'() { return props.onTrigger ? undefined : 'menu' as const },
    get 'aria-expanded'() { return props.onTrigger ? undefined : open() },
    get 'aria-controls'() { return open() ? id : undefined },
    get 'data-tooltip-label'() { return open() ? undefined : props.title ?? (props.iconOnly ? props.triggerName : undefined) },
    onClick: () => props.onTrigger ? props.onTrigger() : open() ? close() : show(),
    onKeyDown: (event: KeyboardEvent) => {
      if (!props.onTrigger && (event.key === 'ArrowDown' || event.key === 'ArrowUp')) {
        event.preventDefault()
        show(event.key === 'ArrowUp')
      }
    },
  }
  const triggerLabel = () => props.attention
    ? `${props.triggerName}${strings.statusSeparator}${props.attention.label}`
    : props.triggerName
  return (
    <div
      class={props.onActivate ? 'dinkster-menu-anchor dinkster-context-menu'
        : props.windowAction ? 'dinkster-menu-anchor dinkster-window-action' : 'dinkster-menu-anchor'}
      data-context-menu={props.contextMenu && !props.onActivate || undefined}
      data-project={props.project ? '' : undefined}
      ref={root}
      role={props.onActivate ? 'group' : undefined}
      tabIndex={props.onActivate ? 0 : undefined}
      aria-label={props.onActivate ? props.triggerName : undefined}
      aria-haspopup={props.onActivate ? 'menu' : undefined}
      aria-expanded={props.onActivate ? open() : undefined}
      aria-controls={props.onActivate && open() ? id : undefined}
      onContextMenu={(event) => {
        if (!props.contextMenu) return
        event.preventDefault()
        event.stopPropagation()
        if (props.onActivate) root.focus({ preventScroll: true })
        showContext(event.clientX, event.clientY, props.onActivate ? root : event.target as Element)
      }}
      onClick={(event) => {
        if (!(event.target as Element).closest('button, a, input, textarea, [role="menu"]')) props.onActivate?.()
      }}
      onKeyDown={(event) => {
        if (props.onActivate && event.target === root && (event.key === 'Enter' || event.key === ' ')) {
          event.preventDefault()
          props.onActivate()
          return
        }
        if (!props.contextMenu || (event.key !== 'ContextMenu' && !(event.shiftKey && event.key === 'F10'))) return
        event.preventDefault()
        event.stopPropagation()
        const host = event.target as Element
        const anchor = host.getBoundingClientRect()
        showContext(anchor.left, anchor.bottom, host)
      }}
      onFocusOut={(event) => {
        if (!root.contains(event.relatedTarget as Node | null)) close()
      }}
    >
      <Show when={!props.contextMenu} fallback={props.children}>
      <Show when={props.triggerIcon} fallback={
      <button
        {...triggerAttributes}
        class="dinkster-button dinkster-menu-trigger"
        data-density={props.density}
        data-fill={props.fill}
        data-role={props.intent}
        data-account={props.account ? '' : undefined}
        data-rail={props.rail ? '' : undefined}
        data-project={props.project ? '' : undefined}
        data-icon-only={props.iconOnly ? '' : undefined}
        type="button"
        aria-label={triggerLabel()}
        aria-busy={props.busy || undefined}
      >
        {props.children}
        <Show when={!props.iconOnly}><ProductIcon icon={ChevronDown} /></Show>
        <Show when={props.attention}>
          {(attention) => <Attention attention={attention()} />}
        </Show>
      </button>
      }>{(icon) => <>
        <ProductIconButton {...triggerAttributes} icon={icon()} label={triggerLabel()} fill={props.fill ?? 'outline'} intent={props.intent} data-density={props.density}
          badge={props.triggerBadge ?? <Show when={props.attention}>{(attention) => <Attention attention={attention()} />}</Show>} />
      </>}</Show>
      </Show>
      <Show when={presence.value()}>
        <div
          ref={menu}
          data-testid={props.menuTestId}
          id={props.filter ? `${id}-surface` : id}
          class="dinkster-menu dinkster-menu-popover"
          popover="manual"
          data-closing={!open() ? '' : undefined}
          inert={!open()}
          aria-hidden={!open() || undefined}
          data-fit-container={props.fitTo || props.bounds ? '' : undefined}
          data-account={props.account ? '' : undefined}
          data-project={props.project ? '' : undefined}
          role={props.filter ? 'group' : 'menu'}
          tabindex="-1"
          aria-label={props.menuName}
          aria-describedby={props.identity ? `${id}-identity` : undefined}
          onPointerMove={(event) => {
            if (!props.filter) return
            const item = (event.target as Element).closest<HTMLButtonElement>('.dinkster-menu-item:not(:disabled)')
            if (item) setActiveItem(item)
          }}
          onFocusIn={(event) => {
            if (props.filter && event.target.matches('.dinkster-menu-item:not(:disabled)')) setActiveItem(event.target as HTMLButtonElement)
          }}
          onKeyDown={(event) => {
            if (event.isComposing) return
            if (event.key === 'Escape') {
              event.preventDefault()
              event.stopPropagation()
              close(true)
            }
            if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) {
              if (event.target === filterInput && (event.key === 'Home' || event.key === 'End')) return
              event.preventDefault()
              const items = enabledItems()
              const current = items.indexOf(
                event.target === filterInput ? activeItem()! : document.activeElement as HTMLButtonElement,
              )
              const last = items.length - 1
              const next =
                event.key === 'Home'
                  ? 0
                  : event.key === 'End'
                    ? last
                    : event.key === 'ArrowDown'
                      ? current === last
                        ? 0
                        : current + 1
                      : current <= 0
                        ? last
                        : current - 1
              const item = items[next]
              if (event.target === filterInput) {
                setActiveItem(item)
                if (item) revealItem(item)
              } else item?.focus()
            }
          }}
        >
          <Show when={props.filter}>
            {(filter) => (
              <div class="dinkster-menu-filter">
                <ProductTextInput
                  ref={filterInput}
                  aria-label={filter().label}
                  aria-controls={id}
                  aria-activedescendant={activeItem()?.id}
                  placeholder={filter().placeholder}
                  value={query()}
                  onInput={(event) => setQuery(event.currentTarget.value)}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter' && !event.isComposing) {
                      event.preventDefault()
                      activeItem()?.click()
                    }
                  }}
                />
              </div>
            )}
          </Show>
          <Show when={props.heading}>
            {(heading) => <div class="dinkster-menu-note" role="presentation">{heading()}</div>}
          </Show>
          <Show when={props.identity}>
            {(identity) => (
              <div
                id={`${id}-identity`}
                class="dinkster-menu-identity"
                role="presentation"
              >
                <strong>{identity().name}</strong>
                <Show when={identity().email}>
                  <span class="dinkster-metadata">{identity().email}</span>
                </Show>
              </div>
            )}
          </Show>
          {/* Index keeps each item's button when the host passes new item objects, so an open
              menu whose items update (a count arriving) keeps focus and stays open. */}
          <div id={props.filter ? id : undefined} role={props.filter ? 'menu' : undefined} aria-label={props.filter ? props.menuName : undefined}>
          <Index each={entries()}>
            {(entry) => (
              <Switch>
                <Match when={entry() === 'separator'}>
                  <div class="dinkster-menu-separator" role="separator" />
                </Match>
                <Match when={menuNote(entry())}>
                  {(note) => (
                    <div class="dinkster-menu-note" role="presentation">
                      {note()}
                    </div>
                  )}
                </Match>
                <Match when={menuItem(entry())}>
                  {(item) => {
                    const descriptionId = createUniqueId()
                    const description = () => item().disabledReason ?? item().description
                    // A function, so the row and the plain item each get their own element.
                    const button = () => (
                      <button
                        id={`${descriptionId}-item`}
                        type="button"
                        role={
                          item().selected !== undefined ? 'menuitemradio'
                            : item().checked !== undefined ? 'menuitemcheckbox' : 'menuitem'
                        }
                        aria-checked={item().selected ?? item().checked}
                        aria-describedby={description() ? descriptionId : undefined}
                        aria-description={item().accessibleDescription}
                        tabindex="-1"
                        aria-label={(() => {
                          const attention = item().attention
                          return attention
                            ? `${item().label}${strings.statusSeparator}${attention.label}`
                            : description() || item().labelContent !== undefined ? item().label : undefined
                        })()}
                        class="dinkster-menu-item"
                        data-tooltip-label={props.project && !description() ? item().label : undefined}
                        data-active={props.filter && activeItem()?.id === `${descriptionId}-item` ? '' : undefined}
                        data-description={description() ? '' : undefined}
                        data-description-mono={item().descriptionMono ? '' : undefined}
                        data-role={item().intent ?? 'neutral'}
                        disabled={item().disabled || !!item().disabledReason}
                        onClick={() => select(item())}
                      >
                        <Show when={item().icon}>
                          {(icon) => <ProductIcon icon={icon()} />}
                        </Show>
                        <Show when={description()} fallback={<span class="dinkster-menu-item-label" data-tooltip-visible-label data-custom-label={item().labelContent !== undefined ? '' : undefined}>{item().labelContent ?? item().label}</span>}>
                          {(description) => (
                            <span class="dinkster-menu-item-copy" data-custom-label={item().labelContent !== undefined ? '' : undefined}>
                              <span class="dinkster-menu-item-label" data-custom-label={item().labelContent !== undefined ? '' : undefined}>{item().labelContent ?? item().label}</span>
                              <span id={descriptionId} class="dinkster-menu-item-description">{description()}</span>
                            </span>
                          )}
                        </Show>
                        <Show when={item().attention}>
                          {(attention) => <Attention attention={attention()} />}
                        </Show>
                        <Show when={item().keys}>
                          {(keys) => <span class="dinkster-menu-item-keys" aria-hidden="true"><ProductShortcut keys={keys()} /></span>}
                        </Show>
                        <Show when={item().selected !== undefined || item().checked !== undefined}>
                          <span class="menu-check" aria-hidden="true">
                            <Show when={item().selected ?? item().checked}><Check class="dinkster-canvas-list-check" /></Show>
                          </span>
                        </Show>
                      </button>
                    )
                    return (
                      <Show when={item().rowAction} fallback={button()}>
                        {(action) => (
                          <div class="dinkster-menu-row" role="none">
                            {button()}
                            <button
                              id={`${descriptionId}-action`}
                              type="button"
                              role="menuitem"
                              tabindex="-1"
                              class="dinkster-menu-item dinkster-menu-row-action"
                              data-active={props.filter && activeItem()?.id === `${descriptionId}-action` ? '' : undefined}
                              aria-label={`${action().label}: ${item().label}`}
                              data-tooltip-label={action().label}
                              onClick={() => {
                                close(true)
                                action().onSelect()
                              }}
                            >
                              <ProductIcon icon={action().icon} />
                            </button>
                          </div>
                        )}
                      </Show>
                    )
                  }}
                </Match>
              </Switch>
            )}
          </Index>
          </div>
          <Show when={props.filter && !entries().some((entry) => menuItem(entry))}>
            <div class="dinkster-menu-note" role="status">{strings.noMenuMatches}</div>
          </Show>
          <ProductScrollbar target={() => menu} />
        </div>
      </Show>
    </div>
  )
}

export function ProductContextMenu(props: {
  label: string
  items: readonly MenuEntry[]
  onActivate?: (() => void) | undefined
  children: JSX.Element
}) {
  return <Menu triggerName={props.label} menuName={props.label} items={props.items} identity={undefined}
    contextMenu onActivate={props.onActivate}>{props.children}</Menu>
}

export function ProductMenu(props: {
  label: string
  /** Non-interactive visible content; label and triggerName keep their names. */
  labelContent?: JSX.Element
  triggerName?: string
  title?: string
  items: readonly MenuEntry[]
  heading?: string | undefined
  onOpen?: () => void
  onClose?: () => void
  ref?: ((control: { open: () => void }) => void) | undefined
  identity?: MenuIdentity
  icon?: LucideIcon
  iconOnly?: boolean
  triggerTestId?: string
  menuTestId?: string
  /** Non-interactive host badge; triggerName includes its accessible explanation. */
  triggerBadge?: JSX.Element
  /** Uses the same chrome wrapper as ProductWindowAction. */
  windowAction?: boolean
  /** panel: the small trigger, as tall as a list row, as on ProductButton. */
  density?: 'panel'
  disabled?: boolean
  /** A borderless text trigger; absent keeps the outlined trigger. */
  fill?: 'quiet'
  /** The trigger's button role, as on ProductButton; absent is neutral. */
  intent?: ProductRole
  /** The preferred trigger edge, before viewport clamping. */
  align?: 'start' | 'end'
  /** Match this container's width without extending below it. */
  fitTo?: () => HTMLElement | undefined
  /** Keep the menu inside this container without matching its width. */
  bounds?: () => HTMLElement | undefined
  /** Shown on the trigger's corner and read after its name. */
  attention?: ProductAttention | undefined
  /** Filters canonical item labels; descriptions and custom presentation do not affect matches. */
  filter?: { label: string; placeholder?: string }
}) {
  return (
    <Menu
      triggerName={props.triggerName ?? props.label}
      menuName={props.label}
      onOpen={props.onOpen}
      onClose={props.onClose}
      items={props.items}
      identity={props.identity}
      iconOnly={props.iconOnly}
      triggerIcon={props.iconOnly ? props.icon : undefined}
      triggerTestId={props.triggerTestId}
      menuTestId={props.menuTestId}
      triggerBadge={props.triggerBadge}
      windowAction={props.windowAction}
      density={props.density}
      disabled={props.disabled}
      fill={props.fill}
      intent={props.intent}
      align={props.align}
      fitTo={props.fitTo}
      bounds={props.bounds}
      attention={props.attention}
      title={props.title}
      heading={props.heading}
      ref={props.ref}
      filter={props.filter}
    >
      <Show when={props.icon}>{(icon) => <ProductIcon icon={icon()} />}</Show>
      <Show when={!props.iconOnly}><span class="dinkster-menu-label" data-compact={!!props.icon} data-tooltip-visible-label>
        {props.labelContent ?? props.label}
      </span></Show>
    </Menu>
  )
}

export function ProductSignInControl(props: {
  pending: boolean
  unavailableReason?: string
  onSignIn: () => void
  onCancel: () => void
  onOpenSignInPage?: (() => void) | undefined
  /** Drawn in a side bar, with the menu opening beside it. */
  rail?: boolean
}) {
  const strings = useProductStrings()
  const label = () => props.pending ? strings.signingIn : props.rail ? strings.accountMenu : strings.signIn
  return (
    <span class="dinkster-sign-in">
      <Menu
        onTrigger={
          props.rail || props.pending || props.unavailableReason ? undefined : props.onSignIn
        }
        triggerName={label()}
        menuName={label()}
        title={label()}
        rail={props.rail}
        busy={props.pending}
        identity={
          props.unavailableReason && !props.pending
            ? { name: props.unavailableReason, email: '' }
            : undefined
        }
        items={
          props.pending
            ? [
                ...(props.onOpenSignInPage
                  ? [
                      {
                        label: strings.openSignInPage,
                        onSelect: props.onOpenSignInPage,
                      },
                    ]
                  : []),
                { label: strings.cancelSignIn, onSelect: props.onCancel },
              ]
            : props.rail && !props.unavailableReason
              ? [{ label: strings.signIn, icon: LogIn, onSelect: props.onSignIn }]
              : []
        }
      >
        <span class="dinkster-sign-in-circle" aria-hidden="true">
          <Show when={props.pending} fallback={<ProductIcon icon={User} />}>
            <span class="dinkster-spinner" />
          </Show>
        </span>
      </Menu>
    </span>
  )
}

/** Site triggers show a picture or initial; the menu identifies the session. */
export function ProductAccountMenu(props: {
  name?: string | null
  email?: string | null
  pictureSrc?: string | null
  onSignOut: () => void
  /** Drawn in a side bar, with the menu opening beside it. */
  rail?: boolean
}) {
  const strings = useProductStrings()
  const name = () => props.name?.trim() ?? ''
  const email = () => props.email?.trim() ?? ''
  const primary = () => name() || email() || strings.signedIn
  const secondary = () => (name() && email() !== name() ? email() : '')
  const [failed, setFailed] = createSignal(false)
  const picture = createMemo(() => {
    if (!props.pictureSrc) return undefined
    try {
      const url = new URL(props.pictureSrc, window.location.href)
      return url.origin === window.location.origin &&
        ['http:', 'https:'].includes(url.protocol)
        ? url.href
        : undefined
    } catch {
      return undefined
    }
  })
  createEffect(() => {
    picture()
    setFailed(false)
  })
  return (
    <Menu
      triggerName={`${strings.accountMenu}: ${primary()}`}
      menuName={strings.accountMenu}
      account
      rail={props.rail}
      identity={{ name: primary(), email: secondary() }}
      items={[
        {
          label: strings.signOut,
          icon: LogOut,
          intent: 'remove',
          onSelect: props.onSignOut,
        },
      ]}
    >
      <span
        class="dinkster-avatar"
        aria-hidden="true"
        // Drawn by the stylesheet so the initial is not part of the visible
        // label that the accessible name has to contain.
        data-initial={[...(name() || email())][0]?.toLocaleUpperCase() ?? ''}
        data-picture={!!picture() && !failed()}
      >
        <Show
          when={picture() && !failed()}
          fallback={
            <Show when={!name() && !email()}>
              <ProductIcon icon={User} />
            </Show>
          }
        >
          <img src={picture()} alt="" onError={() => setFailed(true)} />
        </Show>
      </span>
      <span class="dinkster-menu-label" data-compact="true">
        {primary()}
      </span>
    </Menu>
  )
}

export interface ProductProject {
  id: string
  name: string
}

/** The other projects a project menu lists; the rest are reached through All projects. */
const projectMenuLimit = 8

/**
 * The current project's name on a menu that switches between projects.
 * `projects` are the other projects in the engine's order and stay undefined
 * while they load; the menu opens at once without them.
 */
export function ProductProjectMenu(props: {
  name: string
  projects: readonly ProductProject[] | undefined
  failed?: boolean
  onOpen?: () => void
  onSwitch: (id: string) => void
  onOpenWindow: (id: string) => void
  onAllProjects: () => void
  onNewProject: () => void
}) {
  const strings = useProductStrings()
  let nameElement!: HTMLSpanElement
  const [readableName, setReadableName] = createSignal(true)
  const measureName = () => {
    const name = props.name
    const width = nameElement.clientWidth
    const context = document.createElement('canvas').getContext('2d')
    if (!context) return
    context.font = getComputedStyle(nameElement).font
    setReadableName(context.measureText(name).width <= width ||
      context.measureText(Array.from(name).slice(0, 3).join('') + '...').width <= width)
  }
  createEffect(() => { props.name; queueMicrotask(measureName) })
  onMount(() => {
    let live = true
    const observer = new ResizeObserver(measureName)
    observer.observe(nameElement)
    void document.fonts?.ready.then(() => { if (live) measureName() })
    onCleanup(() => { live = false; observer.disconnect() })
  })
  const others = (): MenuEntry[] =>
    props.failed
      ? [{ note: strings.projectsUnavailable }, 'separator']
      : (props.projects ?? []).length > 0
        ? [
            ...(props.projects ?? [])
              .slice(0, projectMenuLimit)
              .map((project) => ({
                label: project.name,
                selected: false,
                onSelect: () => props.onSwitch(project.id),
                rowAction: {
                  label: strings.openInNewWindow,
                  icon: ExternalLink,
                  onSelect: () => props.onOpenWindow(project.id),
                },
              })),
            'separator' as const,
          ]
        : []
  return (
    <Menu
      triggerName={props.name}
      menuName={strings.projects}
      title={props.name}
      project
      identity={undefined}
      onOpen={props.onOpen}
      items={[
        { label: props.name, selected: true, onSelect: () => {} },
        'separator',
        ...others(),
        {
          label: strings.allProjects,
          icon: LayoutGrid,
          onSelect: props.onAllProjects,
        },
        {
          label: strings.newProject,
          icon: Plus,
          intent: 'add',
          onSelect: props.onNewProject,
        },
      ]}
    >
      <ProductIcon icon={FolderOpen} />
      <span ref={nameElement} class="dinkster-menu-label dinkster-project-name" data-readable={readableName()} data-tooltip-visible-label>
        {props.name}
      </span>
    </Menu>
  )
}
