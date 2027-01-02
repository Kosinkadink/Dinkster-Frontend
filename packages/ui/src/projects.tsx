import {
  For,
  Index,
  Show,
  createContext,
  createEffect,
  createMemo,
  createSignal,
  createUniqueId,
  mergeProps,
  onCleanup,
  onMount,
  useContext,
  splitProps,
  type ComponentProps,
  type JSX,
} from 'solid-js'
import ChevronLeft from 'lucide-solid/icons/chevron-left'
import Copy from 'lucide-solid/icons/copy'
import Plus from 'lucide-solid/icons/plus'
import TriangleAlert from 'lucide-solid/icons/triangle-alert'
import { ProductButton, ProductIcon, ProductTextInput } from './controls.js'
import { ProductPointerChoice, ProductProgress } from './messages.js'
import { ProductCopyButton } from './account.js'
import { ProductActionInfo } from './problem-box.js'
import { copyText } from './clipboard.js'
import { ProductScrollbar } from './scroll.js'

/** One project in the projects page's list. */
export interface ProductProjectEntry {
  id: string
  name: string
  /** When it was last opened, or what is happening to it now. */
  detail: string
  /** Why the detail says what it does, shown on hover, such as why a project opens in its own editor. */
  reason?: string | undefined
  /** Opening shows progress under the row; failed marks it with a warning. */
  state?: 'opening' | 'failed' | 'draft' | undefined
  /** Background job progress: omit value when its total is unknown. */
  progress?: { label: string; value?: number | undefined } | undefined
}

const ProjectBack = createContext<() => JSX.Element>()

/** The projects page body: the list on the left and one project on the right. */
export function ProductProjectsView(props: {
  list?: JSX.Element
  children: JSX.Element
  narrowPanel?: 'list' | 'detail'
  back?: { label: string; onSelect: () => void; disabled?: boolean }
}) {
  let backButton: HTMLDivElement | undefined
  let viewport!: HTMLDivElement
  let listPanel!: HTMLDivElement
  let detailPanel!: HTMLDivElement
  const keepVisibleFocus = (target: EventTarget | null) => {
    const panel = (target as Element | null)?.closest('.dinkster-projects-panel')
    if (!panel) return
    // Selection can hide the focused pane after its row handler has run.
    queueMicrotask(() => {
      if (
        !viewport.isConnected ||
        panel.getClientRects().length ||
        (document.activeElement !== document.body &&
          !panel.contains(document.activeElement))
      )
        return
      const destination = panel.matches('.dinkster-projects-list')
        ? backButton?.querySelector<HTMLButtonElement>('button:not(:disabled)')
        : viewport.querySelector<HTMLElement>(
            '[data-project-selection][tabindex="0"]',
          )
      if (destination?.getClientRects().length) destination.focus()
    })
  }
  return (
    <ProjectBack.Provider
      value={() => (
        <Show when={props.back}>
          {(back) => (
            <div class="dinkster-projects-back" ref={backButton}>
              <ProductButton
                density="panel"
                icon={ChevronLeft}
                disabled={back().disabled}
                onClick={() => back().onSelect()}
              >
                {back().label}
              </ProductButton>
            </div>
          )}
        </Show>
      )}
    >
      <div
        ref={viewport}
        class="dinkster-projects-viewport"
        onClick={(event) => keepVisibleFocus(event.target)}
        onKeyDown={(event) => {
          keepVisibleFocus(event.target)
          if (
            event.key !== 'Escape' ||
            event.defaultPrevented ||
            props.back?.disabled ||
            !backButton?.getClientRects().length
          )
            return
          if (
            (event.target as Element).closest(
              'input, textarea, select, [contenteditable="true"], dialog, [role="menu"]',
            )
          )
            return
          event.preventDefault()
          props.back?.onSelect()
        }}
      >
        <div
          class="dinkster-projects"
          data-list={props.list ? undefined : 'none'}
          data-narrow-panel={props.narrowPanel ?? 'detail'}
        >
          <Show when={props.list}>
            <div ref={listPanel} class="dinkster-projects-panel dinkster-projects-list">
              {props.list}
            </div>
            <ProductScrollbar target={() => listPanel} />
          </Show>
          <div ref={detailPanel} class="dinkster-projects-panel dinkster-projects-detail">
            {props.children}
          </div>
          <ProductScrollbar target={() => detailPanel} />
        </div>
      </div>
    </ProjectBack.Provider>
  )
}

/**
 * The project list. Selection follows the arrow keys, as in a list box; the
 * selected project shows on the right. `projects` is undefined while loading.
 */
export function ProductProjectList(props: {
  title: string
  newLabel: string
  onNew: () => void
  projects: readonly ProductProjectEntry[] | undefined
  selected: string | undefined
  onSelect: (id: string) => void
  loadingLabel: string
  /** A separate action cell keeps controls out of selection options. */
  action?: ((project: ProductProjectEntry) => JSX.Element) | undefined
}) {
  const heading = createUniqueId()
  return (
    <>
      <ProductProjectListHeader
        id={heading}
        title={props.title}
        newLabel={props.newLabel}
        onNew={props.onNew}
      />
      <ProductProjectRows
        labelledBy={heading}
        projects={props.projects}
        selected={props.selected}
        onSelect={props.onSelect}
        loadingLabel={props.loadingLabel}
        action={props.action}
      />
    </>
  )
}

/** The known project-list heading and action stay outside loaded rows. */
export function ProductProjectListHeader(props: {
  id: string
  title: string
  newLabel: string
  onNew?: (() => void) | undefined
}) {
  return (
    <header class="dinkster-projects-list-header">
      <h1 id={props.id} class="dinkster-title">
        {props.title}
      </h1>
      <Show when={props.onNew}><ProductButton onClick={() => props.onNew?.()}>
        <ProductIcon icon={Plus} />
        {props.newLabel}
      </ProductButton></Show>
    </header>
  )
}

/** Rows can arrive separately, labelled by their persistent heading. */
export function ProductProjectRows(props: {
  labelledBy: string
  projects: readonly ProductProjectEntry[] | undefined
  selected: string | undefined
  onSelect: (id: string) => void
  loadingLabel: string
  /** Present for the grid's lifetime, even when no row currently has an action. */
  action?: ((project: ProductProjectEntry) => JSX.Element) | undefined
}) {
  let list!: HTMLUListElement
  const entries = createMemo(
    () => new Map(props.projects?.map((project) => [project.id, project])),
  )
  const move = (event: KeyboardEvent) => {
    const cell = (event.target as HTMLElement).closest('[role="gridcell"]')
    const actionColumn = cell?.hasAttribute('data-project-action')
    if (props.action && event.key === 'ArrowLeft' && actionColumn) {
      event.preventDefault()
      cell?.parentElement
        ?.querySelector<HTMLElement>('[data-project-selection]')
        ?.focus()
      return
    }
    if (props.action && event.target !== cell && !actionColumn) return
    if (props.action && event.key === 'ArrowRight') {
      const action = cell?.parentElement?.querySelector<HTMLButtonElement>(
        'button:not(:disabled)',
      )
      if (action) {
        event.preventDefault()
        action.focus()
      }
      return
    }
    const projects = props.projects ?? []
    const selection = cell?.parentElement?.querySelector(
      '[data-project-selection]',
    )
    const index = props.action
      ? [...list.querySelectorAll('[data-project-selection]')].indexOf(
          selection!,
        )
      : projects.findIndex((project) => project.id === props.selected)
    const next =
      event.key === 'ArrowDown'
        ? Math.min(projects.length - 1, index + 1)
        : event.key === 'ArrowUp'
          ? Math.max(0, index - 1)
          : event.key === 'Home'
            ? 0
            : event.key === 'End'
              ? projects.length - 1
              : undefined
    if (next === undefined || !projects[next]) return
    event.preventDefault()
    const nextSelection = list.querySelectorAll<HTMLElement>(
      '[data-project-selection]',
    )[next]
    if (!actionColumn) props.onSelect(projects[next].id)
    const nextAction = actionColumn
      ? nextSelection?.parentElement?.querySelector<HTMLButtonElement>(
          'button:not(:disabled)',
        )
      : undefined
    ;(nextAction ?? nextSelection)?.focus()
  }
  return (
    <div class="dinkster-projects-row-group">
      <Show
        when={props.projects}
        fallback={
          <div class="dinkster-projects-rows" role="status">
            <span class="dinkster-visually-hidden">{props.loadingLabel}</span>
            <Index each={[0, 1, 2, 3, 4]}>
              {() => <div class="dinkster-skeleton" data-shape="row" />}
            </Index>
          </div>
        }
      >
        {(projects) => (
          <ul
            ref={list}
            class="dinkster-projects-rows"
            role={props.action ? 'grid' : 'listbox'}
            aria-labelledby={props.labelledBy}
            onKeyDown={move}
          >
            <For each={projects().map((project) => project.id)}>
              {(id) => {
                const project = mergeProps(() => entries().get(id)!)
                let actionCell: HTMLDivElement | undefined
                onMount(() => {
                  const cell = actionCell
                  if (!cell) return
                  let focusedAction: HTMLButtonElement | undefined
                  const trackFocus = (event: FocusEvent) => {
                    const button = (event.target as HTMLElement).closest(
                      'button',
                    )
                    focusedAction =
                      button && cell.contains(button) ? button : undefined
                  }
                  const observer = new MutationObserver(() => {
                    const button = focusedAction
                    if (
                      button &&
                      cell.isConnected &&
                      (button.disabled || button.getAttribute('aria-disabled') === 'true' || !button.isConnected) &&
                      (document.activeElement === button ||
                        document.activeElement === document.body)
                    ) {
                      focusedAction = undefined
                      cell.parentElement
                        ?.querySelector<HTMLElement>('[data-project-selection]')
                        ?.focus()
                    }
                  })
                  document.addEventListener('focusin', trackFocus)
                  observer.observe(cell, {
                    childList: true,
                    subtree: true,
                    attributes: true,
                    attributeFilter: ['disabled', 'aria-disabled'],
                  })
                  onCleanup(() => {
                    observer.disconnect()
                    document.removeEventListener('focusin', trackFocus)
                  })
                })
                const copy = () => (
                  <>
                    <span class="dinkster-project-row-name">
                      {project.name}
                    </span>
                    <span
                      class="dinkster-project-row-detail"
                      data-tooltip-label={project.reason}
                      data-tooltip-visible-label
                    >
                      <Show when={project.state === 'failed'}>
                        <ProductIcon icon={TriangleAlert} />
                      </Show>
                      {project.detail}
                    </span>
                    <Show when={project.state === 'opening'}>
                      <Show
                        when={project.progress}
                        fallback={
                          <span class="dinkster-progress" aria-hidden="true" />
                        }
                      >
                        {(progress) => (
                          <ProductProgress
                            label={progress().label}
                            value={progress().value}
                          />
                        )}
                      </Show>
                    </Show>
                  </>
                )
                return (
                  <li
                    class="dinkster-project-row"
                    role={props.action ? 'row' : 'option'}
                    aria-selected={project.id === props.selected}
                    tabindex={
                      props.action
                        ? undefined
                        : project.id === props.selected
                          ? 0
                          : -1
                    }
                    data-project-selection={props.action ? undefined : ''}
                    data-state={project.state}
                    data-actions={props.action ? '' : undefined}
                    onClick={() => {
                      if (!props.action) props.onSelect(project.id)
                    }}
                  >
                    <Show when={props.action} fallback={copy()}>
                      {(action) => (
                        <>
                          <div
                            class="dinkster-project-row-copy"
                            role="gridcell"
                            data-project-selection=""
                            tabindex={project.id === props.selected ? 0 : -1}
                            onClick={() => props.onSelect(project.id)}
                            onKeyDown={(event) => {
                              if (event.key === 'Enter' || event.key === ' ') {
                                event.preventDefault()
                                props.onSelect(project.id)
                              }
                            }}
                          >
                            {copy()}
                          </div>
                          <div
                            ref={actionCell}
                            class="dinkster-project-row-action"
                            role="gridcell"
                            data-project-action=""
                          >
                            {action()(project)}
                          </div>
                        </>
                      )}
                    </Show>
                  </li>
                )
              }}
            </For>
          </ul>
        )}
      </Show>
    </div>
  )
}

/** The selected project's name, when it was opened, and its actions. */
export function ProductProjectHeader(props: {
  title: string
  icon?: ComponentProps<typeof ProductIcon>['icon']
  subtitle?: string | undefined
  /** A late answer that belongs at the end of the subtitle, after a dot. */
  detail?: string | undefined
  /** A failed late answer, shown at the end of the subtitle; pass it instead of detail. */
  problem?: JSX.Element
  actions?: JSX.Element
}) {
  const back = useContext(ProjectBack)
  return (
    <header class="dinkster-project-header">
      {back?.()}
      <div class="dinkster-project-header-copy">
        <h2 class="dinkster-title"><Show when={props.icon}>{(icon) => <ProductIcon icon={icon()} />}</Show>{props.title}</h2>
        <Show when={props.subtitle}>
          <p class="dinkster-description">
            <span>{props.subtitle}</span>
            <Show when={props.detail}>
              <span class="dinkster-project-header-detail">{props.detail}</span>
            </Show>
            {props.problem}
          </p>
        </Show>
      </div>
      <div class="dinkster-actions">{props.actions}</div>
    </header>
  )
}

/** One fact of a project, such as where its files are, with an optional action on it. */
export interface ProductProjectFact {
  label: string
  value: JSX.Element
  /** An unavailable fact keeps its place without exposing its content or actions. */
  visible?: boolean | undefined
  /** Keep the label row as tall as a late panel-density action. */
  reserveAction?: boolean | undefined
  detail?: string | undefined
  note?: JSX.Element
  noteAlign?: 'row' | 'value'
  /** What the fact covers, behind an information icon beside its label, shown on hover and focus. */
  info?: string | undefined
  action?: JSX.Element
}

let pathTextContext: CanvasRenderingContext2D | null | undefined
let pathFontsReady: Promise<FontFaceSet> | undefined

/** A complete path wraps between folders, or inside one that exceeds the line. */
export function ProductFullPath(props: { value: string }) {
  return <code class="dinkster-path-full" dir="ltr">
    <For each={props.value.match(/[^/\\]*[/\\]|[^/\\]+$/g)}>{(part) => <><span class="dinkster-path-component">{part}</span><wbr /></>}</For>
  </code>
}

/** A read-only path opens its full value without replacing the shortened label. */
export function ProductPath(props: { value: string; tooltip?: string; copy?: () => Promise<void>; disabled?: boolean; plain?: boolean }) {
  const [open, setOpen] = createSignal(false)
  const id = createUniqueId()
  let anchor!: HTMLButtonElement
  return <Show when={props.tooltip === undefined} fallback={<ProductPathText {...props} />}>
    <span class="dinkster-path-field" data-plain={props.plain ? '' : undefined}>
      <ProductButton ref={anchor} aria-haspopup="dialog" aria-expanded={open()} aria-controls={open() ? id : undefined}
        disabled={props.disabled}
        onClick={() => setOpen(!open())}>
        <ProductPathText value={props.value} passive />
        <ProductIcon icon={Copy} />
      </ProductButton>
      <Show when={open()}>
        <ProductPointerChoice id={id} anchor={anchor} aria-label={props.value} data-path=""
          onDismiss={() => { setOpen(false); anchor.focus({ preventScroll: true }) }}
          message={<ProductFullPath value={props.value} />}
          action={<ProductCopyButton fill="outline" disabled={props.disabled} copy={() => props.copy ? props.copy() : copyText(props.value)} />} />
      </Show>
    </span>
  </Show>
}

/** Editable overlays and filename-only labels keep their existing selectable text presentation. */
function ProductPathText(props: { value: string; tooltip?: string; passive?: boolean }) {
  let path!: HTMLElement
  let available = 0
  const [displayed, setDisplayed] = createSignal(props.value)
  const shortened = () => displayed() !== props.value
  const measure = () => {
    if (!path.isConnected || !available) return
    pathTextContext ??= document.createElement('canvas').getContext('2d')
    if (!pathTextContext) return
    const context = pathTextContext
    const style = getComputedStyle(path)
    context.font = style.font
    context.letterSpacing = style.letterSpacing
    const fits = (candidate: string) => context.measureText(candidate).width <= available
    const value = props.value
    if (fits(value)) {
      setDisplayed(value)
      return
    }
    const folders = Array.from(value.matchAll(/[^/\\]+/g))
    if (/^[a-z]:$/i.test(folders[0]?.[0] ?? '')) folders.shift()
    const last = folders.at(-1)
    const ending = last ? value.slice(last.index) : value
    let fitted = ending
    if (fits(ending)) {
      let head = 0
      let tail = folders.length - 1
      const candidate = (start: number, end: number) =>
        start >= end
          ? value
          : (start ? value.slice(0, folders[start]!.index) : '') +
            '...' + value.slice(folders[end - 1]!.index + folders[end - 1]![0].length)
      if (folders.length > 1 && fits(candidate(0, tail))) fitted = candidate(0, tail)
      while (tail > head && fits(candidate(head, tail - 1))) {
        tail--
        fitted = candidate(head, tail)
      }
      while (head < tail && fits(candidate(head + 1, tail))) {
        head++
        fitted = candidate(head, tail)
      }
    } else {
      // Only a final folder that cannot fit on its own loses characters.
      const characters = Array.from(ending)
      let low = 0
      let high = characters.length
      fitted = '...'
      while (low < high) {
        const keep = Math.ceil((low + high) / 2)
        const candidate = '...' + characters.slice(characters.length - keep).join('')
        if (fits(candidate)) {
          fitted = candidate
          low = keep
        } else high = keep - 1
      }
    }
    setDisplayed(fitted)
  }
  createEffect(() => {
    props.value
    queueMicrotask(measure)
  })
  onMount(() => {
    const observer = new ResizeObserver(([entry]) => {
      available = entry?.contentRect.width ?? 0
      if (props.passive) {
        const button = path.parentElement!
        const icon = button.querySelector('.dinkster-icon')!
        available -= icon.getBoundingClientRect().width + parseFloat(getComputedStyle(button).columnGap)
      }
      measure()
    })
    observer.observe(props.passive ? path.parentElement! : path)
    // Reading fonts.ready flushes layout; share it across mounted paths.
    void (pathFontsReady ??= document.fonts?.ready)?.then(measure)
    onCleanup(() => observer.disconnect())
  })
  return (
    <code
      ref={path}
      class="dinkster-path"
      tabIndex={!props.passive && (shortened() || props.tooltip !== undefined) ? 0 : undefined}
      data-tooltip-label={props.passive ? undefined : props.tooltip ?? (shortened() ? props.value : undefined)}
      data-tooltip-path=""
      onCopy={(event) => {
        if (!event.clipboardData) return
        event.clipboardData.setData('text/plain', props.value)
        event.preventDefault()
      }}
    >
      <span class="dinkster-visually-hidden">{props.value}</span>
      <span aria-hidden="true">{displayed()}</span>
    </code>
  )
}

/** Editable paths show their full value while focused and shorten only their unfocused presentation. */
export function ProductPathInput(props: Omit<ComponentProps<typeof ProductTextInput>, 'value'> & { value: string }) {
  const [local, input] = splitProps(props, ['value'])
  return (
    <span class="dinkster-path-input" data-filled={local.value ? '' : undefined}>
      <ProductTextInput {...input} value={local.value} data-tooltip-label={local.value || undefined} data-tooltip-path="" />
      <span class="dinkster-path-input-display" aria-hidden="true" inert>
        <ProductPathText value={local.value} />
      </span>
    </span>
  )
}

/**
 * A project's facts in two equal boxes, one per column, so each action sits
 * at the right edge of the box that holds its fact. An empty column draws no
 * box and leaves its half of the width empty.
 */
export function ProductProjectFacts(props: {
  label: string
  columns: readonly [
    readonly ProductProjectFact[],
    readonly ProductProjectFact[],
  ]
}) {
  return (
    <div class="dinkster-project-facts" role="group" aria-label={props.label}>
      <Index each={props.columns}>
        {(column) => (
          <Show when={column().length > 0}>
            <dl class="dinkster-project-facts-box">
              <For each={column()}>
                {(item) => (
                  <div class="dinkster-project-fact" data-visible={item.visible} data-reserve-action={item.reserveAction || undefined}
                    aria-hidden={item.visible === false || undefined} inert={item.visible === false}>
                    <dt>
                      {item.label}
                      <Show when={item.info}>
                        {(info) => (
                          <span class="dinkster-project-fact-info">
                            <ProductActionInfo description={info()} />
                          </span>
                        )}
                      </Show>
                    </dt>
                    <dd>
                      <div class="dinkster-project-fact-value">
                        {item.value}
                        <Show when={item.detail}>
                          <span class="dinkster-project-fact-detail">
                            {' - '}
                            {item.detail}
                          </span>
                        </Show>
                      </div>
                      {item.action}
                    </dd>
                    <Show when={item.note}>
                      <dd class="dinkster-project-fact-note" data-align={item.noteAlign}>{item.note}</dd>
                    </Show>
                  </div>
                )}
              </For>
            </dl>
          </Show>
        )}
      </Index>
    </div>
  )
}

/**
 * A titled part of the project detail, such as its workflows, with a count or
 * action at its end, or right after the title with `asideAfterTitle`.
 */
export function ProductProjectSection(props: {
  title: string
  icon?: ComponentProps<typeof ProductIcon>['icon']
  aside?: JSX.Element
  asideAfterTitle?: boolean
  children?: JSX.Element
}) {
  const id = createUniqueId()
  return (
    <section class="dinkster-project-section" aria-labelledby={id}>
      <header class="dinkster-project-section-header" data-aside={props.asideAfterTitle ? 'after-title' : undefined}>
        <h3 id={id} class="dinkster-project-section-title">
          <Show when={props.icon}>{(icon) => <ProductIcon icon={icon()} />}</Show>
          {props.title}
        </h3>
        {props.aside}
      </header>
      {props.children}
    </section>
  )
}

/** Tiles in rows: `wide` for workflow previews, `narrow` for output pictures. */
export function ProductTileGrid(props: {
  size: 'wide' | 'narrow'
  children: JSX.Element
}) {
  return (
    <div class="dinkster-tile-grid" data-size={props.size}>
      {props.children}
    </div>
  )
}

/** A placeholder in the shape of what is loading. */
export function ProductSkeleton(props: {
  shape: 'row' | 'title' | 'line' | 'tile'
}) {
  return (
    <div
      class="dinkster-skeleton"
      data-shape={props.shape}
      aria-hidden="true"
    />
  )
}
