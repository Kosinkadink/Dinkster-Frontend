import {
  For,
  Show,
  createEffect,
  createSignal,
  createUniqueId,
  onCleanup,
  onMount,
  type Accessor,
  type JSX,
} from 'solid-js'
import type { LucideIcon } from 'lucide-solid'
import { DINKSTER } from '@dinkster/core/display-tokens'
import ChevronRight from 'lucide-solid/icons/chevron-right'
import Menu from 'lucide-solid/icons/menu'
import components from '@dinkster/branding/components' with { type: 'json' }
import symbolUrl from '../../../branding/svg/dinkster-symbol-color.svg?url'
import wordmarkUrl from '../../../branding/svg/dinkster-wordmark-color-dark.svg?url'
import lightWordmarkUrl from '../../../branding/svg/dinkster-wordmark-color-light.svg?url'
import shellSymbol from '../../../branding/svg/dinkster-symbol-color.svg?raw'
import shellWordmark from '../../../branding/svg/dinkster-wordmark-color-dark.svg?raw'
import { ProductIcon } from './controls.js'
import { useProductStrings } from './strings.js'
import { useFieldFocus } from './field-focus.js'
import { ProductTooltip } from './tooltip.js'
import { ProductScrollbar } from './scroll.js'
import { attachDomTooltips, TooltipController, type DomTooltipTarget } from './tooltip-controller.js'

export function ProductBrandMark() {
  return <img class="dinkster-brand-mark" src={symbolUrl} alt="" />
}

export function ProductWordmark(props: { theme?: 'dark' | 'light' }) {
  return (
    <img
      class="dinkster-wordmark"
      src={props.theme === 'light' ? lightWordmarkUrl : wordmarkUrl}
      alt={DINKSTER}
    />
  )
}

/** A standalone site flow has no shell navigation or top bar. */
export function ProductAuthCard(props: {
  title: string | undefined
  signIn?: boolean
  children: JSX.Element
  footer?: JSX.Element
}) {
  let card!: HTMLElement
  let content!: HTMLDivElement
  onMount(() => {
    let height: number | undefined
    let width: number | undefined
    let animation: Animation | undefined
    const observer = new ResizeObserver(() => {
      const style = getComputedStyle(card)
      const frame = content.getBoundingClientRect()
      const next =
        frame.height +
        parseFloat(style.paddingTop) +
        parseFloat(style.paddingBottom) +
        parseFloat(style.borderTopWidth) +
        parseFloat(style.borderBottomWidth)
      const resized = width !== frame.width
      width = frame.width
      if (next === height && !resized) return
      const from =
        animation?.playState === 'running'
          ? card.getBoundingClientRect().height
          : height
      animation?.cancel()
      height = next
      if (
        from === undefined ||
        resized ||
        matchMedia('(prefers-reduced-motion: reduce)').matches
      )
        return
      // Animate the measured change, then return to intrinsic height.
      animation = card.animate(
        [{ height: `${from}px` }, { height: `${next}px` }],
        {
          duration: 200,
          easing: components.motion.easing,
        },
      )
    })
    observer.observe(content)
    onCleanup(() => {
      observer.disconnect()
      animation?.cancel()
    })
  })
  return (
    <main class="dinkster-auth" data-sign-in={props.signIn || undefined}>
      <div class="dinkster-auth-column">
        <ProductWordmark />
        <section ref={card} class="dinkster-auth-card" aria-label={props.title}>
          <div ref={content} class="dinkster-auth-card-content">
            <Show when={props.title}>
              {(title) => <h1 class="dinkster-title">{title()}</h1>}
            </Show>
            {props.children}
          </div>
        </section>
        {props.footer}
      </div>
    </main>
  )
}

export function ProductPanel(props: { fill?: 'quiet'; fit?: 'message' | undefined; children: JSX.Element }) {
  return (
    <div class="dinkster-panel" data-fill={props.fill} data-fit={props.fit}>
      {props.children}
    </div>
  )
}

export function ProductWindowIdentity(props: {
  qa?: boolean
  development?: boolean
  service?: 'qa' | 'custom' | undefined
}) {
  const strings = useProductStrings()
  const service = () => props.service ?? (props.qa ? 'qa' : undefined)
  const description = () =>
    [
      service() === 'qa'
        ? strings.qaServices
        : service() === 'custom'
          ? strings.customServices
          : '',
      props.development ? strings.developmentProject : '',
    ]
      .filter(Boolean)
      .join(', ')
  const marking = () =>
    [
      service() === 'qa'
        ? strings.qaShort
        : service() === 'custom'
          ? strings.customServiceShort
          : '',
      props.development ? strings.developmentShort : '',
    ]
      .filter(Boolean)
      .join(' ')
  return (
    <Show when={service() || props.development}>
      <span class="dinkster-window-identity">
        <span class="dinkster-window-identity-wide">
          <Show when={service() === 'qa'}>
            <span>{strings.qaMark}</span>
          </Show>
          <Show when={service() === 'custom'}>
            <span
              class="dinkster-window-identity-custom"
              data-tooltip-label={strings.customServices}
            >
              {strings.customServiceShort}
            </span>
          </Show>
          <Show when={props.development}>
            <span data-tooltip-label={strings.developmentProject}>
              {strings.development}
            </span>
          </Show>
        </span>
        <span
          class="dinkster-window-identity-compact"
          role="note"
          data-tooltip-label={description()}
          aria-label={description()}
        >
          {marking()}
        </span>
      </span>
    </Show>
  )
}

export function ProductWindowChrome(props: {
  title: string
  platform: 'darwin' | 'win32' | 'linux'
  qa?: boolean
  development?: boolean
}) {
  return (
    <header
      class="dinkster-window-chrome dinkster-desktop-bar"
      data-platform={props.platform}
    >
      <ProductBrandMark />
      <span class="dinkster-brand-title">{props.title}</span>
      <ProductWindowIdentity
        qa={props.qa ?? false}
        development={props.development ?? false}
      />
    </header>
  )
}

export function ProductWindowToolbar(props: {
  title: string
  platform: 'darwin' | 'win32' | 'linux'
  brand: JSX.Element
  search: JSX.Element
  /** Controls drawn just left of the search action, which stays centred. */
  navigation?: JSX.Element
  actions: JSX.Element | ((narrow: Accessor<boolean>) => JSX.Element)
  onNarrowChange?: (narrow: boolean) => void
  service?: string | undefined
  serviceKind?: 'qa' | 'custom' | undefined
  account?: JSX.Element
  qa?: boolean
  development?: boolean
}) {
  let host!: HTMLElement
  let search!: HTMLDivElement
  let navigation: HTMLDivElement | undefined
  const [narrow, setNarrow] = createSignal(false)
  createEffect(() => props.onNarrowChange?.(narrow()))
  onMount(() => {
    const observer = new ResizeObserver(() => {
      const frame = host.getBoundingClientRect()
      const slot = search.getBoundingClientRect()
      const action = search.querySelector<HTMLElement>(
        ':scope > .dinkster-window-action',
      )
      const width = action?.getBoundingClientRect().width ?? 0
      // Navigation precedes the action in the row and moves with it, so the action never centres
      // closer to the slot's start than the navigation's width.
      const reserved = navigation?.isConnected
        ? navigation.getBoundingClientRect().width +
          parseFloat(getComputedStyle(navigation).marginRight)
        : 0
      const left = Math.max(
        reserved,
        Math.min(
          slot.width - width,
          frame.left + (frame.width - width) / 2 - slot.left,
        ),
      )
      if (action) action.style.left = `${left - reserved}px`
      if (navigation) navigation.style.left = `${left - reserved}px`
      setNarrow(
        frame.width -
          parseFloat(getComputedStyle(host).paddingLeft) -
          parseFloat(getComputedStyle(host).paddingRight) <
          components.layout.toolbarFullRowWidth,
      )
    })
    observer.observe(host)
    observer.observe(search)
    if (navigation) observer.observe(navigation)
    onCleanup(() => observer.disconnect())
  })
  return (
    <header
      ref={host}
      class="dinkster-desktop-bar dinkster-window-toolbar-host"
      data-platform={props.platform}
      data-service-kind={props.serviceKind}
      aria-label={props.title}
    >
      <div class="dinkster-window-toolbar">
        <div class="dinkster-window-toolbar-brand">{props.brand}</div>
        <div ref={search} class="dinkster-window-toolbar-search">
          <Show when={props.navigation}>
            <div
              ref={navigation}
              class="dinkster-window-toolbar-navigation"
            >
              {props.navigation}
            </div>
          </Show>
          {props.search}
        </div>
        <div class="dinkster-window-toolbar-actions">
          {typeof props.actions === 'function'
            ? props.actions(narrow)
            : props.actions}
        </div>
        <Show when={props.service}>
          <span class="dinkster-window-toolbar-service">{props.service}</span>
        </Show>
        <ProductWindowIdentity
          qa={props.qa ?? false}
          development={props.development ?? false}
          service={props.serviceKind}
        />
        <Show when={props.account}>
          <div class="dinkster-window-toolbar-account">{props.account}</div>
        </Show>
      </div>
    </header>
  )
}

export interface ProductNavigationItem {
  label: string
  href: string
  icon: LucideIcon
  /** Pages under this item, listed in headings while the item is current. */
  groups?: readonly ProductNavigationGroup[]
}

export interface ProductNavigationGroup {
  label: string
  items: readonly { label: string; href: string }[]
}

/** A heading that opens and closes its pages. Only the heading holding the
 * current page starts open, and moving to a page opens its heading. */
function ProductNavigationGroups(props: {
  groups: readonly ProductNavigationGroup[]
  currentHref: string
  onSelect: (event: MouseEvent, href: string) => void
}) {
  const holding = () =>
    props.groups.find((group) =>
      group.items.some((item) => item.href === props.currentHref),
    )?.label
  const [open, setOpen] = createSignal<ReadonlySet<string>>(new Set())
  createEffect(() => {
    const label = holding()
    if (label !== undefined && !open().has(label))
      setOpen((current) => new Set([...current, label]))
  })
  const toggle = (label: string) =>
    setOpen((current) => {
      const next = new Set(current)
      if (!next.delete(label)) next.add(label)
      return next
    })
  return (
    <For each={props.groups}>
      {(group) => {
        const listId = createUniqueId()
        return (
          <>
            <button
              type="button"
              class="dinkster-nav-group"
              aria-expanded={open().has(group.label)}
              aria-controls={listId}
              onClick={() => toggle(group.label)}
            >
              <ProductIcon icon={ChevronRight} />
              {group.label}
            </button>
            <div
              id={listId}
              class="dinkster-nav-pages"
              hidden={!open().has(group.label)}
            >
              <For each={group.items}>
                {(item) => (
                  <a
                    class="dinkster-nav-page"
                    href={item.href}
                    aria-current={
                      props.currentHref === item.href ? 'page' : undefined
                    }
                    onClick={(event) => props.onSelect(event, item.href)}
                  >
                    {item.label}
                  </a>
                )}
              </For>
            </div>
          </>
        )
      }}
    </For>
  )
}

const mountedShells = new WeakMap<Document, number>()

export function ProductShell(props: {
  title: string
  navigation: readonly ProductNavigationItem[]
  currentHref: string
  onNavigate: (href: string) => void
  account?: JSX.Element
  /** The form the page content uses when it differs from the shell's, such
   * as site-form components shown inside an app-form frame. */
  contentDensity?: 'app' | 'site' | undefined
  children: JSX.Element
}) {
  useFieldFocus()
  const strings = useProductStrings()
  let shell!: HTMLDivElement
  const tooltips = new TooltipController()
  const [tooltip, setTooltip] = createSignal(tooltips.visible)
  tooltips.register({
    id: 'shell.dom',
    resolve(target, options) {
      const dom = target as Partial<DomTooltipTarget>
      return dom.kind === 'dom' && dom.label ? {
        lines: [dom.label],
        ...(dom.shortcut ? { shortcut: dom.shortcut } : {}),
        ...(options.detailed && dom.detail ? { detail: dom.detail } : {}),
      } : undefined
    },
  })
  onMount(() => {
    const document = shell.ownerDocument
    mountedShells.set(document, (mountedShells.get(document) ?? 0) + 1)
    document.documentElement.setAttribute('data-shell-topbar', '')
    const detach = attachDomTooltips(shell, tooltips)
    const unsubscribe = tooltips.subscribe(() => setTooltip(tooltips.visible))
    onCleanup(() => {
      detach()
      unsubscribe()
      tooltips.hide()
      const remaining = mountedShells.get(document)! - 1
      if (remaining === 0) {
        mountedShells.delete(document)
        document.documentElement.removeAttribute('data-shell-topbar')
      } else mountedShells.set(document, remaining)
    })
  })
  const [open, setOpen] = createSignal(false)
  const [paintReady, setPaintReady] = createSignal(false)
  onMount(() => {
    let disposed = false
    const reveal = () => { if (!disposed) setPaintReady(true) }
    const timeout = window.setTimeout(reveal, 200)
    void Promise.all([
      document.fonts.load('400 1em "Noto Sans"'),
      document.fonts.load('700 1em "Noto Sans"'),
      document.fonts.load('400 1em "Noto Sans Mono"'),
    ]).then(reveal, reveal)
    onCleanup(() => {
      disposed = true
      window.clearTimeout(timeout)
    })
  })
  const navigationId = createUniqueId()
  let navigationToggle!: HTMLButtonElement
  let sidebar!: HTMLElement
  let nav!: HTMLElement
  let main!: HTMLElement
  const select = (event: MouseEvent, href: string) => {
    if (
      event.button !== 0 ||
      event.ctrlKey ||
      event.metaKey ||
      event.altKey ||
      event.shiftKey
    )
      return
    event.preventDefault()
    const closing = open()
    props.onNavigate(href)
    setOpen(false)
    if (closing) main.focus()
  }
  createEffect(() => {
    if (!open()) return
    const dismiss = (event: PointerEvent) => {
      if (
        !sidebar.contains(event.target as Node) &&
        !navigationToggle.contains(event.target as Node)
      )
        setOpen(false)
    }
    const resize = () => setOpen(false)
    document.addEventListener('pointerdown', dismiss)
    window.addEventListener('resize', resize)
    onCleanup(() => {
      document.removeEventListener('pointerdown', dismiss)
      window.removeEventListener('resize', resize)
    })
  })
  return (
    <div
      ref={shell}
      class="dinkster-shell"
      data-paint-ready={paintReady()}
      data-navigation={props.navigation.length > 0}
      onKeyDown={(event) => {
        // A dialog or menu that is handling Escape keeps it.
        if (
          event.key === 'Escape' &&
          open() &&
          !event.defaultPrevented &&
          !(event.target as Element).closest('dialog')
        ) {
          event.preventDefault()
          setOpen(false)
          navigationToggle.focus()
        }
      }}
    >
      <header class="dinkster-topbar">
        <div class="dinkster-topbar-inner">
          <div class="dinkster-brand">
            <Show when={props.navigation.length > 0}>
              <button
                type="button"
                class="dinkster-button dinkster-mobile-nav"
                data-icon-only=""
                aria-label={strings.toggleNavigation}
                ref={navigationToggle}
                aria-expanded={open()}
                aria-controls={navigationId}
                onClick={() => setOpen(!open())}
              >
                <ProductIcon icon={Menu} />
              </button>
            </Show>
            <span class="dinkster-brand-mark" aria-hidden="true" innerHTML={shellSymbol.replaceAll('id="', 'id="shell-symbol-').replaceAll('url(#', 'url(#shell-symbol-')} />
            <span class="dinkster-wordmark" role="img" aria-label={DINKSTER} innerHTML={shellWordmark.replaceAll('id="', 'id="shell-wordmark-').replaceAll('url(#', 'url(#shell-wordmark-')} />
            <strong class="dinkster-brand-title">{props.title}</strong>
          </div>
          {props.account}
        </div>
      </header>
      <div class="dinkster-shell-body">
        <Show when={props.navigation.length > 0}>
          <aside class="dinkster-sidebar" data-open={open()} ref={sidebar}>
            <nav
              ref={nav}
              id={navigationId}
              class="dinkster-nav"
              aria-label={strings.mainNavigation}
            >
              <For each={props.navigation}>
                {(item) => {
                  const inside = () =>
                    item.groups?.some((group) =>
                      group.items.some(
                        (page) => page.href === props.currentHref,
                      ),
                    ) ?? false
                  return (
                    <>
                      <a
                        class="dinkster-nav-item"
                        href={item.href}
                        aria-current={
                          props.currentHref === item.href
                            ? 'page'
                            : inside()
                              ? 'true'
                              : undefined
                        }
                        onClick={(event) => select(event, item.href)}
                      >
                        <ProductIcon icon={item.icon} />
                        {item.label}
                      </a>
                      <Show
                        when={
                          item.groups &&
                          (props.currentHref === item.href || inside())
                        }
                      >
                        <ProductNavigationGroups
                          groups={item.groups!}
                          currentHref={props.currentHref}
                          onSelect={select}
                        />
                      </Show>
                    </>
                  )
                }}
              </For>
            </nav>
            <ProductScrollbar target={() => nav} />
          </aside>
          <ProductScrollbar target={() => sidebar} />
        </Show>
        <main
          class="dinkster-page"
          data-density={props.contentDensity}
          tabindex="-1"
          ref={main}
        >
          {props.children}
        </main>
      </div>
      <Show when={tooltip()}>{(tip) => <ProductTooltip tip={tip()} label={strings.contextHelp} />}</Show>
      <ProductScrollbar page />
    </div>
  )
}

export function ProductPage(props: {
  title: string
  description?: string
  table?: boolean
  children: JSX.Element
}) {
  return (
    <div
      class="dinkster-content dinkster-stack"
      data-width={props.table ? 'table' : undefined}
    >
      <header class="dinkster-stack">
        <h1 class="dinkster-title">{props.title}</h1>
        <Show when={props.description}>
          <p class="dinkster-description">{props.description}</p>
        </Show>
      </header>
      {props.children}
    </div>
  )
}

export function ProductSection(props: {
  id?: string
  title: string
  description?: string
  children: JSX.Element
}) {
  const id = createUniqueId()
  return (
    <section id={props.id} class="dinkster-stack" aria-labelledby={id}>
      <h2 id={id} class="dinkster-heading">
        {props.title}
      </h2>
      <Show when={props.description}>
        <p class="dinkster-description">{props.description}</p>
      </Show>
      {props.children}
    </section>
  )
}

export function ProductList(props: {
  label: string
  variant?: 'plain' | 'grouped' | 'cards' | 'timeline'
  children: JSX.Element
}) {
  return (
    <ul class="dinkster-list" data-variant={props.variant} aria-label={props.label}>
      {props.children}
    </ul>
  )
}

export function ProductListRow(props: {
  title: JSX.Element
  description?: JSX.Element
  /** Keeps description controls outside the row's activation or fold button. */
  descriptionOutsideAction?: boolean
  leading?: JSX.Element
  trailing?: JSX.Element
  action?: JSX.Element
  status?: JSX.Element
  expanded?: boolean
  /** Keeps the fold arrow's space but does not draw it, also on a row that does not fold, so this row's text lines up with rows that fold. */
  quietFold?: boolean
  onToggle?: (expanded: boolean) => void
  onActivate?: () => void
  ref?: (element: HTMLButtonElement) => void
  tabIndex?: number
  pressed?: boolean
  current?: boolean
  children?: JSX.Element
  testId?: string
  dataAttributes?: Readonly<Record<`data-${string}`, string | undefined>>
}) {
  useFieldFocus()
  const detailsId = createUniqueId()
  const expandable = () => props.expanded !== undefined
  const copy = () => <>
    <Show when={expandable() || props.quietFold === true}><ProductIcon icon={ChevronRight} /></Show>
    {props.leading}
    <span class="dinkster-row-copy">
      <span>{props.title}</span>
      <Show when={!props.descriptionOutsideAction && props.description}>
        {(description) => <span class="dinkster-metadata">{description()}</span>}
      </Show>
    </span>
    <Show when={props.trailing}>{(trailing) => <span class="dinkster-row-trailing">{trailing()}</span>}</Show>
  </>
  return (
    <li {...props.dataAttributes} class="dinkster-row" data-testid={props.testId} data-expanded={props.expanded} aria-current={props.current ? 'step' : undefined} data-quiet-fold={props.quietFold ? '' : undefined}>
      <div class="dinkster-row-heading">
        <Show when={props.onToggle || props.onActivate} fallback={<div class="dinkster-row-main">{copy()}</div>}>
          <button
            type="button"
            class="dinkster-row-main"
            ref={props.ref}
            tabIndex={props.tabIndex}
            aria-pressed={props.pressed}
            aria-expanded={props.expanded}
            aria-controls={expandable() ? detailsId : undefined}
            onClick={() => props.onToggle ? props.onToggle(!props.expanded) : props.onActivate?.()}
          >
            {copy()}
          </button>
        </Show>
        <Show when={props.action}>{(action) => <div class="dinkster-row-action">{action()}</div>}</Show>
      </div>
      <Show when={props.descriptionOutsideAction && props.description}>
        {(description) => <div class="dinkster-row-description dinkster-metadata">{description()}</div>}
      </Show>
      <Show when={props.status}>{(status) => <div class="dinkster-row-status">{status()}</div>}</Show>
      <Show when={expandable()}>
        <div id={detailsId} class="dinkster-row-details" hidden={!props.expanded}>
          <Show when={props.expanded}>{props.children}</Show>
        </div>
      </Show>
    </li>
  )
}

export function ProductTable<T>(props: {
  label: string
  variant?: 'quiet'
  columns: readonly { label: string; cell: (row: T) => JSX.Element }[]
  rows: readonly T[]
}) {
  let scroll!: HTMLDivElement
  return (
    <div class="dinkster-table-scroll dinkster-scroll-frame" data-variant={props.variant}>
      <div ref={scroll} class="dinkster-scroll-viewport" role="region" aria-label={props.label} tabindex="0">
        <table class="dinkster-table">
          <caption class="dinkster-visually-hidden">{props.label}</caption>
          <thead>
            <tr>
              <For each={props.columns}>
                {(column) => <th scope="col">{column.label}</th>}
              </For>
            </tr>
          </thead>
          <tbody>
            <For each={props.rows}>
              {(row) => (
                <tr>
                  <For each={props.columns}>
                    {(column) => <td data-label={props.variant === 'quiet' ? column.label : undefined}>{column.cell(row)}</td>}
                  </For>
                </tr>
              )}
            </For>
          </tbody>
        </table>
      </div>
      <ProductScrollbar target={() => scroll} outside />
    </div>
  )
}

/** A short line under a table cell's value, such as why that value changes. */
export function ProductTableNote(props: { tone?: 'warning'; children: JSX.Element }) {
  return <span class="dinkster-table-note" data-tone={props.tone}>{props.children}</span>
}

export function ProductDialogEmptyState(props: {
  message: string
  action?: JSX.Element
}) {
  return (
    <div class="dinkster-dialog-empty">
      <p class="dinkster-description">{props.message}</p>
      {props.action}
    </div>
  )
}

/** Keep live regions quiet while the visual clock advances. */
export function ProductWaitClock() {
  const [elapsed, setElapsed] = createSignal(0)
  onMount(() => {
    const start = performance.now()
    const timer = setInterval(() => setElapsed(Math.floor((performance.now() - start) / 1000)), 1000)
    onCleanup(() => clearInterval(timer))
  })
  return <Show when={elapsed() >= 3}>
    <span aria-hidden="true"> {Math.floor(elapsed() / 60)}:{String(elapsed() % 60).padStart(2, '0')}</span>
  </Show>
}

export function ProductLoading(props: { label: string; presentation?: 'value' }) {
  const label = () => `${props.label.trim().replace(/(?:\.{3}|\u2026)$/, '')}...`
  return (
    <Show when={props.presentation !== 'value'} fallback={
      <span class="dinkster-description" role="status">{label()}<ProductWaitClock /></span>
    }>
      <div class="dinkster-loading" role="status">
        <span class="dinkster-spinner" aria-hidden="true" />
        <span>{label()}<ProductWaitClock /></span>
      </div>
    </Show>
  )
}
