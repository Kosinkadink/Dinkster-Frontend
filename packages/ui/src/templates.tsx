import {
  For,
  Show,
  createEffect,
  createSignal,
  createUniqueId,
  type JSX,
} from 'solid-js'
import Check from 'lucide-solid/icons/check'
import ChevronLeft from 'lucide-solid/icons/chevron-left'
import Download from 'lucide-solid/icons/download'
import { ProductIcon, ProductButton, ProductSearchInput } from './controls.js'
import { ProductPageAnswer, ProductPageLoad } from './page-load-content.js'
import type { createPageLoad } from './page-load.js'
import { ProductPanelMessage } from './messages.js'
import { ProductScrollbar } from './scroll.js'
import { ProductImage } from './image.js'
import { createVirtualWindow } from './virtual-list.js'

/** One template on the Templates page. */
export interface ProductTemplateEntry {
  id: string
  name: string
  /** The line under the name: the model family, or that it needs no models. */
  family: string
  /** Address of a result made with the template. Without one, its workflow is drawn instead. */
  picture?: string | undefined
  /** A video result's length, such as 0:05. */
  length?: string | undefined
  /** How much is left to download, such as 6.4 GB. Absent when every model is here. */
  missing?: string | undefined
  /** While its models download, how far along they are, from 0 to 1. */
  progress?: number | undefined
}

/** One group on the left of the Templates page, such as Image or SDXL. */
export interface ProductTemplateGroup {
  id: string
  label: string
  count: number
}

/** The picture of a template: its result, or its workflow drawn when it has none. */
function TemplatePicture(props: {
  entry: ProductTemplateEntry
  drawing: (entry: ProductTemplateEntry) => JSX.Element
  marks?: boolean
}) {
  let progress: HTMLSpanElement | undefined
  createEffect(() => {
    if (progress && props.entry.progress !== undefined)
      progress.style.width = `${Math.round(props.entry.progress * 100)}%`
  })
  return (
    <span class="dinkster-template-picture">
      <Show when={props.entry.picture} fallback={props.drawing(props.entry)}>
        {(picture) => <ProductImage src={picture()} alt="" loading="eager" draggable />}
      </Show>
      <Show when={props.marks}>
        <Show when={props.entry.length}>
          <span class="dinkster-template-mark" data-place="end">
            {props.entry.length}
          </span>
        </Show>
        <Show
          when={
            props.entry.progress !== undefined
              ? `${Math.round(props.entry.progress * 100)}%`
              : props.entry.missing
          }
        >
          {(amount) => (
            <span class="dinkster-template-mark">
              <ProductIcon icon={Download} />
              {amount()}
            </span>
          )}
        </Show>
        <Show when={props.entry.progress !== undefined}>
          <span
            ref={progress}
            class="dinkster-template-progress"
            aria-hidden="true"
          />
        </Show>
      </Show>
    </span>
  )
}

/**
 * Template tiles to pick from. One click selects, a double click or Enter
 * opens; the arrow keys move the selection across and down the rows.
 */
export function ProductTemplateTiles(props: {
  label: string
  templates: readonly ProductTemplateEntry[]
  selected: string | undefined
  onSelect: (id: string) => void
  onOpen: (id: string) => void
  drawing: (entry: ProductTemplateEntry) => JSX.Element
}) {
  let list: HTMLUListElement | undefined
  const [listRef, setListRef] = createSignal<HTMLUListElement>()
  const [columns, setColumns] = createSignal(3)
  const measureColumns = () => {
    if (!list) return 1
    const tiles = [...list.querySelectorAll<HTMLElement>('[role="option"]')]
    const top = tiles[0]?.offsetTop
    const detected = Math.max(
      1,
      tiles.filter((tile) => tile.offsetTop === top).length,
    )
    setColumns(detected)
    return detected
  }
  const windowSlice = createVirtualWindow({
    count: () => props.templates.length,
    scrollElement: listRef,
    rowHeight: 220,
    columns,
    overscanRows: 4,
    threshold: 64,
    pinnedIndex: () =>
      props.templates.findIndex((template) => template.id === props.selected),
  })
  const move = (event: KeyboardEvent) => {
    const templates = props.templates
    const index = templates.findIndex(
      (template) => template.id === props.selected,
    )
    if (event.key === 'Enter' && templates[index]) {
      event.preventDefault()
      props.onOpen(templates[index].id)
      return
    }
    const cols = measureColumns()
    const next =
      event.key === 'ArrowRight'
        ? index + 1
        : event.key === 'ArrowLeft'
          ? index - 1
          : event.key === 'ArrowDown'
            ? index + cols
            : event.key === 'ArrowUp'
              ? index - cols
              : event.key === 'Home'
                ? 0
                : event.key === 'End'
                  ? templates.length - 1
                  : undefined
    if (next === undefined) return
    event.preventDefault()
    const targetIndex = Math.min(templates.length - 1, Math.max(0, next))
    const target = templates[targetIndex]
    if (!target) return
    props.onSelect(target.id)
    queueMicrotask(() => {
      list
        ?.querySelector<HTMLElement>(`[data-template-index="${targetIndex}"]`)
        ?.focus()
    })
  }
  const focusable = (id: string, index: number) =>
    props.templates.some((template) => template.id === props.selected)
      ? id === props.selected
      : index === 0
  return (
    <>
    <ul
      ref={(el) => {
        list = el
        setListRef(el)
      }}
      class="dinkster-template-tiles"
      role="listbox"
      aria-label={props.label}
      onKeyDown={move}
    >
      <Show when={windowSlice().active && windowSlice().topSpace > 0}>
        <li
          role="presentation"
          aria-hidden="true"
          style={{
            'grid-column': '1 / -1',
            height: `${windowSlice().topSpace}px`,
          }}
        />
      </Show>
      <For each={props.templates.slice(windowSlice().start, windowSlice().end)}>
        {(template, offset) => {
          const index = () => windowSlice().start + offset()
          return (
            <li
              class="dinkster-template-tile"
              role="option"
              data-template-index={index()}
              aria-selected={template.id === props.selected}
              tabindex={focusable(template.id, index()) ? 0 : -1}
              onClick={() => props.onSelect(template.id)}
              onDblClick={() => props.onOpen(template.id)}
            >
              <TemplatePicture entry={template} drawing={props.drawing} marks />
              <span class="dinkster-template-caption">
                <span class="dinkster-template-name">{template.name}</span>
                <span class="dinkster-template-family">{template.family}</span>
              </span>
            </li>
          )
        }}
      </For>
      <Show when={windowSlice().active && windowSlice().bottomSpace > 0}>
        <li
          role="presentation"
          aria-hidden="true"
          style={{
            'grid-column': '1 / -1',
            height: `${windowSlice().bottomSpace}px`,
          }}
        />
      </Show>
    </ul>
    <ProductScrollbar target={() => list} />
    </>
  )
}

/**
 * The Templates page: groups on the left, the search and the tiles in the
 * middle, and the selected template on the right. `templates` is undefined
 * while loading.
 */
export function ProductTemplatesPage<T>(props: {
  title: string
  groups: readonly {
    label: string
    rows: readonly ProductTemplateGroup[]
  }[]
  group: string
  onGroup: (id: string) => void
  searchLabel: string
  clearSearchLabel: string
  search: string
  onSearch: (value: string) => void
  /** The way out, such as a "Blank workflow" button. */
  leave: JSX.Element
  templates: readonly ProductTemplateEntry[] | undefined
  selected: string | undefined
  onSelect: (id: string) => void
  onOpen: (id: string) => void
  drawing: (entry: ProductTemplateEntry) => JSX.Element
  loadingLabel: string
  load?: {
    page: ReturnType<typeof createPageLoad<T>>
    read: () => Promise<T>
  }
  /** Shown in place of the tiles when no template is in the group or matches the search. */
  empty: JSX.Element
  error?: JSX.Element
  onCancel?: () => void
  pending?: boolean
  children?: JSX.Element
}) {
  const heading = createUniqueId()
  const [detail, setDetail] = createSignal(false)
  let page!: HTMLDivElement
  let back: HTMLDivElement | undefined
  let groupsPanel!: HTMLDivElement
  const select = (id: string) => {
    props.onSelect(id)
    setDetail(true)
    queueMicrotask(() => {
      if (back?.getClientRects().length) back.querySelector('button')?.focus()
    })
  }
  const showList = () => {
    setDetail(false)
    queueMicrotask(() =>
      page
        .querySelector<HTMLElement>(
          '.dinkster-template-tile[aria-selected="true"]',
        )
        ?.focus(),
    )
  }
  const escape = (event: KeyboardEvent) => {
    if (event.key !== 'Escape' || event.defaultPrevented || props.pending)
      return
    if (detail() && back?.getClientRects().length) showList()
    else if (props.search !== '') {
      props.onSearch('')
      page.querySelector<HTMLInputElement>('input[type="search"]')?.focus()
    } else if (props.onCancel) props.onCancel()
    else return
    event.preventDefault()
    event.stopPropagation()
  }
  const moveGroup = (event: KeyboardEvent) => {
    const rows = props.groups.flatMap((group) => group.rows)
    const index = rows.findIndex((row) => row.id === props.group)
    const next =
      event.key === 'ArrowDown'
        ? index + 1
        : event.key === 'ArrowUp'
          ? index - 1
          : undefined
    const target = next === undefined ? undefined : rows[next]
    if (!target) return
    event.preventDefault()
    props.onGroup(target.id)
    ;(event.currentTarget as HTMLElement)
      .closest('.dinkster-templates-groups')
      ?.querySelector<HTMLElement>(`[data-group="${CSS.escape(target.id)}"]`)
      ?.focus()
  }
  const tiles = () => (
    <Show when={props.templates}>
      {(templates) => (
        <Show
          when={templates().length > 0}
          fallback={
            props.error ?? <Show when={!props.load?.page.error()}>
              {typeof props.empty === 'string' ? <ProductPanelMessage tone="empty" message={props.empty} /> : props.empty}
            </Show>
          }
        >
          <ProductTemplateTiles
            label={props.title}
            templates={templates()}
            selected={props.selected}
            onSelect={select}
            onOpen={props.onOpen}
            drawing={props.drawing}
          />
        </Show>
      )}
    </Show>
  )
  const groups = () => (
    <For each={props.groups}>
      {(group) => {
        const label = createUniqueId()
        return (
          <>
            <span id={label} class="dinkster-templates-group-label">
              {group.label}
            </span>
            <ul
              class="dinkster-list-rows"
              role="listbox"
              aria-labelledby={label}
              onKeyDown={moveGroup}
            >
              <For each={group.rows}>
                {(row) => (
                  <li
                    class="dinkster-list-row dinkster-template-filter"
                    role="option"
                    data-group={row.id}
                    aria-selected={row.id === props.group}
                    tabindex={row.id === props.group ? 0 : -1}
                    onClick={() => props.onGroup(row.id)}
                  >
                    <span class="dinkster-list-row-name">{row.label}</span>
                    <span class="dinkster-template-filter-count">
                      {row.count}
                    </span>
                  </li>
                )}
              </For>
            </ul>
          </>
        )
      }}
    </For>
  )
  return (
    <div class="dinkster-templates-viewport" ref={page} onKeyDown={escape}>
      <div
        class="dinkster-templates"
        data-narrow-panel={detail() ? 'detail' : 'list'}
        data-empty={props.templates?.length === 0 ? 'true' : undefined}
        role="region"
        aria-labelledby={heading}
      >
        <div ref={groupsPanel} class="dinkster-templates-groups">
          <h1 id={heading} class="dinkster-title">
            {props.title}
          </h1>
          <Show when={props.load} fallback={groups()}>
            {(load) => (
              <ProductPageAnswer page={load().page}>
                {groups()}
              </ProductPageAnswer>
            )}
          </Show>
        </div>
        <ProductScrollbar target={() => groupsPanel} />
        <div class="dinkster-templates-main">
          <div class="dinkster-templates-bar">
            <span class="dinkster-templates-search">
              <ProductSearchInput
                clearLabel={props.clearSearchLabel}
                aria-label={props.searchLabel}
                placeholder={props.searchLabel}
                value={props.search}
                onInput={(event) => props.onSearch(event.currentTarget.value)}
              />
            </span>
            {props.leave}
          </div>
          <Show when={props.load} fallback={tiles()}>
            {(load) => (
              <ProductPageLoad
                page={load().page}
                read={load().read}
                loadingLabel={props.loadingLabel}
              >
                {tiles()}
              </ProductPageLoad>
            )}
          </Show>
        </div>
        <Show
          when={
            (!props.load || props.load.page.value() !== undefined) &&
            props.templates !== undefined &&
            props.templates.length > 0 &&
            props.children
          }
        >
          <aside class="dinkster-template-detail">
            <div class="dinkster-templates-back" ref={back}>
              <ProductButton
                density="panel"
                icon={ChevronLeft}
                onClick={showList}
              >
                {props.title}
              </ProductButton>
            </div>
            <Show when={props.load} fallback={props.children}>
              {(load) => (
                <ProductPageAnswer page={load().page}>
                  {props.children}
                </ProductPageAnswer>
              )}
            </Show>
          </aside>
        </Show>
      </div>
    </div>
  )
}

/** One model a template needs, and whether it is on this computer. */
export interface ProductTemplateModel {
  name: string
  size?: string | undefined
  here: boolean
  pending?: boolean | undefined
  downloading?: boolean | undefined
}

/**
 * The selected template: its picture with a switch to its workflow, what it
 * is, the models it needs, where it comes from, and its actions.
 */
export function ProductTemplateDetail(props: {
  template: ProductTemplateEntry
  drawing: (entry: ProductTemplateEntry) => JSX.Element
  /** Which view the picture shows; without a result picture only the workflow is shown. */
  view: 'result' | 'workflow'
  onView: (view: 'result' | 'workflow') => void
  viewLabels: { result: string; workflow: string }
  /** The second line, such as "SDXL - Image". */
  summary: string
  description?: string | undefined
  needs?:
    | {
        label: string
        /** Such as "1 of 3 on this computer". */
        summary: string
        hereLabel: string
        missingLabel: string
        downloadingLabel: string
        pendingLabel?: string
        models: readonly ProductTemplateModel[]
      }
    | undefined
  facts: readonly { label: string; value: string; detail?: string }[]
  actions: JSX.Element
}) {
  const heading = createUniqueId()
  let content!: HTMLDivElement
  const view = () => (props.template.picture ? props.view : 'workflow')
  const views = ['result', 'workflow'] as const
  const switchView = (event: KeyboardEvent) => {
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return
    event.preventDefault()
    const next = view() === 'result' ? 'workflow' : 'result'
    props.onView(next)
    ;(event.currentTarget as HTMLElement)
      .querySelector<HTMLElement>(`[data-view="${next}"]`)
      ?.focus()
  }
  return (
    <>
      <div ref={content} class="dinkster-template-content">
        <TemplatePicture
          entry={
            view() === 'workflow'
              ? { ...props.template, picture: undefined }
              : props.template
          }
          drawing={props.drawing}
        />
        <Show when={props.template.picture}>
          <div
            class="dinkster-template-views"
            role="tablist"
            aria-label={props.template.name}
            onKeyDown={switchView}
          >
            <For each={views}>
              {(option) => (
                <span
                  class="dinkster-template-view"
                  role="tab"
                  data-view={option}
                  aria-selected={view() === option}
                  tabindex={view() === option ? 0 : -1}
                  onClick={() => props.onView(option)}
                >
                  {props.viewLabels[option]}
                </span>
              )}
            </For>
          </div>
        </Show>
        <header class="dinkster-template-heading">
          <h2 id={heading} class="dinkster-title">
            {props.template.name}
          </h2>
          <span class="dinkster-description">{props.summary}</span>
        </header>
        <Show when={props.description}>
          <p class="dinkster-description">{props.description}</p>
        </Show>
        <Show when={props.needs}>
          {(needs) => (
            <section class="dinkster-template-box" aria-label={needs().label}>
              <header class="dinkster-template-box-header">
                <span>{needs().label}</span>
                <span>{needs().summary}</span>
              </header>
              <ul class="dinkster-template-models">
                <For each={needs().models}>
                  {(model) => (
                    <li class="dinkster-template-model">
                      <span
                        class="dinkster-template-model-name"
                        data-tooltip-label={model.name}
                        data-tooltip-visible-label
                      >
                        {model.name}
                      </span>
                      <span class="dinkster-template-model-size">
                        {model.size}
                      </span>
                      <span
                        class="dinkster-template-model-state"
                        data-state={
                          model.pending
                            ? 'pending'
                            : model.downloading
                              ? 'downloading'
                              : model.here
                                ? 'here'
                                : 'missing'
                        }
                      >
                        <Show
                          when={
                            !model.pending && model.here && !model.downloading
                          }
                        >
                          <ProductIcon icon={Check} />
                        </Show>
                        {model.pending
                          ? needs().pendingLabel
                          : model.downloading
                            ? needs().downloadingLabel
                            : model.here
                              ? needs().hereLabel
                              : needs().missingLabel}
                      </span>
                    </li>
                  )}
                </For>
              </ul>
            </section>
          )}
        </Show>
        <dl class="dinkster-template-box">
          <For each={props.facts}>
            {(fact) => (
              <div class="dinkster-template-fact">
                <dt>{fact.label}</dt>
                <dd>
                  {fact.value}
                  <Show when={fact.detail}>
                    <span class="dinkster-template-fact-detail">
                      {' '}
                      {fact.detail}
                    </span>
                  </Show>
                </dd>
              </div>
            )}
          </For>
        </dl>
      </div>
      <ProductScrollbar target={() => content} />
      <div class="dinkster-template-actions">{props.actions}</div>
    </>
  )
}

/**
 * A template's models downloading, in place of its download button: quiet
 * text with how far along it is and the same thin line as its tile.
 */
export function ProductTemplateDownload(props: {
  /** Such as "Downloading 2 models, 41%". */
  label: string
  /** From 0 to 1. */
  progress: number
  /** A way to stop the download, such as a text button. */
  stop?: JSX.Element
}) {
  let line: HTMLSpanElement | undefined
  createEffect(() => {
    if (line) line.style.width = `${Math.round(props.progress * 100)}%`
  })
  return (
    <span class="dinkster-template-download" role="status">
      <span class="dinkster-template-download-label">
        {props.label}
        {props.stop}
      </span>
      <span class="dinkster-template-download-track" aria-hidden="true">
        <span ref={line} class="dinkster-template-progress" />
      </span>
    </span>
  )
}
