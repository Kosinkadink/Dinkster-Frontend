import {
  type JSX,
  For,
  Show,
  createEffect,
  createMemo,
  createSignal,
  onCleanup,
  onMount,
} from 'solid-js'
import Check from 'lucide-solid/icons/check'
import Download from 'lucide-solid/icons/download'
import Ellipsis from 'lucide-solid/icons/ellipsis'
import type { LucideIcon } from 'lucide-solid'
import { ProductFacts } from './account.js'
import { ProductIcon, ProductButton } from './controls.js'
import { ProductList, ProductListRow } from './layout.js'
import { ProductMenu, type ProductMenuItem } from './menu.js'
import { ProductProgress } from './messages.js'
import { useProductStrings } from './strings.js'
import EyeOff from 'lucide-solid/icons/eye-off'

export interface ProductModelVersion {
  readonly id: string
  readonly name: string
  readonly size?: string
  readonly precision?: string
  readonly state:
    | 'installed'
    | 'not-downloaded'
    | 'downloading'
    | 'checking'
    | 'failed'
    | 'unavailable'
  readonly progress?: number | undefined
  readonly message?: string
  /** When the file was last changed, in words; shown at the right with `factsLine`. */
  readonly age?: string
  readonly facts?: readonly {
    readonly label: string
    readonly value: JSX.Element
    readonly monospace?: boolean
  }[]
}

export interface ProductModel {
  readonly id: string
  readonly name: string
  readonly kind: string
  /** The line under a model with several versions, in place of its type, such as the version in use and its size. */
  readonly facts?: string
  readonly versions: readonly ProductModelVersion[]
}

export interface ProductModelListProps {
  readonly label: string
  readonly models: readonly ProductModel[]
  /** Opaque app-owned keys, including the digest when versions require it. */
  readonly selected?: readonly {
    readonly modelId: string
    readonly versionId: string
  }[]
  readonly inlineDetails?: boolean
  readonly ref?: (handle: ProductModelListHandle) => void
  /** Inspects any version without changing chosen keys or starting a download. */
  readonly onSelect?: (modelId: string, versionId: string) => void
  /** Installed activation only; browse callers can commit through their own action. */
  readonly onChoose?: (modelId: string, versionId: string) => void
  readonly onDownload?: (modelId: string, versionId: string) => void
  readonly onHide?: (modelId: string, versionId: string) => void
  /** Replaces only an opened installed version's actions; undefined keeps defaults. */
  readonly renderActions?: (modelId: string, versionId: string) => JSX.Element
  /** A small icon before each model's name. */
  readonly icon?: LucideIcon
  /**
   * The size joins the type on the line under the name ("Checkpoint, 6.5 GB")
   * and a version's age sits at the right. A model that opens only to its
   * details draws no fold arrow.
   */
  readonly factsLine?: boolean
  /**
   * A model in `selected` shows a check at the right in place of its age,
   * size or version count, unless it is downloading or waiting to be; a
   * model with several versions shows it when one of them is selected.
   */
  readonly checkSelected?: boolean
  /** Leaves the type out of the line under each name, for a list of one type. */
  readonly hideKind?: boolean
  /** The menu on the row under the pointer; versionId is absent on a model with several versions. No items, no button. */
  readonly menu?: (modelId: string, versionId: string | undefined) => readonly ProductMenuItem[]
  /** Initial row count rendered per scroll chunk; defaults to 60 so large model libraries open without long tasks. */
  readonly pageSize?: number
}

export interface ProductModelListHandle {
  /** Focuses the first visible row; arrow keys then inspect without choosing. */
  focusFirst(): void
}

/** Presentation only: callers retain exact model identity, filtering and acquisition. */
export function ProductModelList(props: ProductModelListProps) {
  const strings = useProductStrings()
  const [expandedModels, setExpandedModels] = createSignal<ReadonlySet<string>>(
    new Set(),
  )
  const [expandedVersions, setExpandedVersions] = createSignal<
    ReadonlySet<string>
  >(new Set())
  const [focusedKey, setFocusedKey] = createSignal<string>()
  const pageSize = () => Math.max(1, props.pageSize ?? 60)
  const [renderedCount, setRenderedCount] = createSignal(pageSize())
  let lastScope = ''
  createEffect(() => {
    const list = props.models
    const chunk = pageSize()
    const scope = `${chunk}:${list.length}:${list[0]?.id ?? ''}:${list[1]?.id ?? ''}`
    if (scope !== lastScope) {
      lastScope = scope
      setRenderedCount(chunk)
    }
  })
  const renderedModels = createMemo(() => props.models.slice(0, renderedCount()))
  const hasMore = () => renderedCount() < props.models.length
  const loadMore = (target?: number) => {
    setRenderedCount((current) => Math.min(props.models.length, Math.max(target ?? current + pageSize(), current)))
  }
  const selectedVersionSet = createMemo(() => new Set(
    (props.selected ?? []).map((item) => `${item.modelId}\0${item.versionId}`),
  ))
  const selectedModelSet = createMemo(() => new Set((props.selected ?? []).map((item) => item.modelId)))
  const controls = new Map<
    string,
    { button: HTMLButtonElement; inspect?: () => void }
  >()
  const modelKey = (model: ProductModel) => JSON.stringify([model.id])
  const versionKey = (model: ProductModel, version: ProductModelVersion) =>
    JSON.stringify([model.id, version.id])
  const visibleKeys = createMemo(() =>
    renderedModels().flatMap((model) =>
      model.versions.length > 1
        ? [
            modelKey(model),
            ...(expandedModels().has(model.id)
              ? model.versions.map((version) => versionKey(model, version))
              : []),
          ]
        : model.versions.map((version) => versionKey(model, version)),
    ),
  )
  const tabStop = createMemo(
    () => visibleKeys().find((key) => key === focusedKey()) ?? visibleKeys()[0],
  )
  const register = (
    key: string,
    button: HTMLButtonElement,
    inspect?: () => void,
  ) => {
    controls.set(key, { button, ...(inspect ? { inspect } : {}) })
    onCleanup(() => {
      if (controls.get(key)?.button === button) controls.delete(key)
    })
  }
  const controlOf = (target: EventTarget | null) =>
    [...controls].find(([, control]) => control.button === target)
  onMount(() =>
    props.ref?.({
      focusFirst: () => {
        const first = visibleKeys()[0]
        if (first !== undefined) controls.get(first)?.button.focus()
      },
    }),
  )
  const focus = (event: FocusEvent) => {
    const entry = controlOf(event.target)
    if (!entry) return
    setFocusedKey(entry[0])
    entry[1].inspect?.()
  }
  const move = (event: KeyboardEvent) => {
    if (event.defaultPrevented) return
    const entry = controlOf(event.target)
    if (!entry) return
    const keys = visibleKeys()
    const index = keys.indexOf(entry[0])
    let next: number
    switch (event.key) {
      case 'ArrowDown':
        if (index >= keys.length - 1 && hasMore()) {
          event.preventDefault()
          loadMore()
          queueMicrotask(() => {
            const expanded = visibleKeys()
            const target = expanded[Math.min(index + 1, expanded.length - 1)]
            if (target !== undefined) controls.get(target)?.button.focus()
          })
          return
        }
        next = Math.min(index + 1, keys.length - 1)
        break
      case 'ArrowUp':
        next = Math.max(index - 1, 0)
        break
      case 'Home':
        next = 0
        break
      case 'End':
        if (hasMore()) {
          event.preventDefault()
          loadMore(props.models.length)
          queueMicrotask(() => {
            const expanded = visibleKeys()
            const target = expanded[expanded.length - 1]
            if (target !== undefined) controls.get(target)?.button.focus()
          })
          return
        }
        next = keys.length - 1
        break
      default:
        return
    }
    const key = keys[next]
    if (key === undefined) return
    event.preventDefault()
    controls.get(key)?.button.focus()
  }
  const CheckMark = () => (
    <span class="dinkster-model-check">
      <ProductIcon icon={Check} />
    </span>
  )
  const RowIcon = () => (
    <Show when={props.icon}>{(icon) => <ProductIcon icon={icon()} />}</Show>
  )
  function RowMenu(propsMenu: {
    modelId: string
    versionId?: string
    name: string
  }) {
    const items = () =>
      props.menu?.(propsMenu.modelId, propsMenu.versionId) ?? []
    return (
      <Show when={items().length > 0}>
        <ProductMenu
          label={`${strings.modelActions}: ${propsMenu.name}`}
          icon={Ellipsis}
          iconOnly
          fill="quiet"
          align="end"
          anchor={(trigger) => trigger.closest('.dinkster-row-heading')}
          items={items()}
        />
      </Show>
    )
  }
  function Version(propsRow: {
    model: ProductModel
    version: ProductModelVersion
    grouped: boolean
  }) {
    const version = () => propsRow.version
    const model = () => propsRow.model
    const key = createMemo(() => versionKey(model(), version()))
    const open = () => expandedVersions().has(key())
    const hasDetails = () =>
      props.inlineDetails !== false &&
      (Boolean(version().facts?.length) ||
        (version().state === 'installed' &&
          Boolean(props.onHide || props.renderActions)))
    const actions = createMemo(() =>
      props.inlineDetails !== false && open() && version().state === 'installed'
        ? props.renderActions?.(model().id, version().id)
        : undefined,
    )
    const title = () => (propsRow.grouped ? version().name : model().name)
    const selected = () =>
      selectedVersionSet().has(`${model().id}\0${version().id}`)
    const stateLabel = () => {
      switch (version().state) {
        case 'installed':
          return ''
        case 'not-downloaded':
          return strings.modelNotDownloaded
        case 'downloading':
          return strings.modelDownloading
        case 'checking':
          return strings.modelChecking
        case 'failed':
          return strings.modelDownloadFailed
        case 'unavailable':
          return strings.modelUnavailable
      }
    }
    const act = (
      callback: ((modelId: string, versionId: string) => void) | undefined,
    ) => callback?.(model().id, version().id)
    const progressing = () =>
      version().state === 'downloading' || version().state === 'checking'
    const downloadable = () =>
      version().state === 'not-downloaded' && props.onDownload !== undefined
    const activate = () => {
      act(props.onSelect)
      setFocusedKey(key())
      if (version().state === 'installed') act(props.onChoose)
    }
    const toggle = (expanded: boolean) => {
      setExpandedVersions((previous) => {
        const next = new Set(previous)
        if (expanded) next.add(key())
        else next.delete(key())
        return next
      })
      activate()
    }
    const factsLine = () => props.factsLine === true && !propsRow.grouped
    const summary = () => {
      const facts = [
        propsRow.grouped || props.hideKind === true ? undefined : model().kind,
        version().precision !== title() ? version().precision : undefined,
        factsLine() && !progressing() && !downloadable() ? version().size : undefined,
      ].filter(Boolean)
      // A state after other facts follows a comma: "2 GB, not downloaded".
      const state = stateLabel()
      const shown = progressing()
        ? undefined
        : (version().message ??
          (facts.length > 0 && state
            ? state.charAt(0).toLocaleLowerCase() + state.slice(1)
            : state))
      return [...facts, shown].filter(Boolean).join(', ')
    }
    return (
      <ProductListRow
        ref={(button) => register(key(), button, () => act(props.onSelect))}
        tabIndex={tabStop() === key() ? 0 : -1}
        pressed={selected()}
        quietFold={props.factsLine === true}
        leading={propsRow.grouped ? undefined : <RowIcon />}
        {...(hasDetails()
          ? {
              get expanded() {
                return open()
              },
              onToggle: toggle,
            }
          : { onActivate: activate })}
        title={
          <span
            class="dinkster-model-name"
            data-tooltip-label={factsLine() ? title() : undefined}
            data-tooltip-visible-label={factsLine() ? '' : undefined}
          >
            {title()}
          </span>
        }
        description={
          summary() ? (
            <span class="dinkster-model-summary" data-state={version().state}>
              {summary()}
            </span>
          ) : undefined
        }
        status={
          progressing() ? (
            <div>
              <ProductProgress
                label={`${model().name}: ${version().name}`}
                value={version().progress}
              />
            </div>
          ) : undefined
        }
        trailing={
          props.checkSelected === true && selected() && !progressing() && !downloadable() ? (
            <CheckMark />
          ) : !downloadable() ? (
            <span class="dinkster-model-size">
              {progressing()
                ? (version().message ?? stateLabel())
                : factsLine() ? version().age : version().size}
            </span>
          ) : undefined
        }
        action={
          !propsRow.grouped && !downloadable() ? (
            <RowMenu modelId={model().id} versionId={version().id} name={title()} />
          ) : downloadable() ? (
            <ProductButton
              density="panel"
              icon={Download}
              aria-label={`${strings.modelDownload}: ${title()}`}
              intent="add"
              onClick={() => act(props.onDownload)}
            >
              {version().size ?? strings.modelDownload}
            </ProductButton>
          ) : undefined
        }
      >
        <Show when={version().facts?.length}>
          <ProductFacts
            label={title()}
            items={(version().facts ?? []).map((fact) => ({
              label: fact.label,
              value: fact.monospace ? (
                <span class="dinkster-mono">{fact.value}</span>
              ) : (
                fact.value
              ),
            }))}
          />
        </Show>
        <Show when={version().state === 'installed'}>
          <Show
            when={actions() !== undefined}
            fallback={
              <div class="dinkster-model-actions">
                <Show when={props.onHide}>
                  <div class="dinkster-model-hide">
                    <ProductButton
                      density="panel"
                      icon={EyeOff}
                      onClick={() => act(props.onHide)}
                    >
                      {strings.modelHide}
                    </ProductButton>
                  </div>
                </Show>
              </div>
            }
          >
            {actions()}
          </Show>
        </Show>
      </ProductListRow>
    )
  }
  function Model(propsRow: { model: ProductModel }) {
    const model = () => propsRow.model
    const open = () => expandedModels().has(model().id)
    const installed = () =>
      model().versions.filter((version) => version.state === 'installed').length
    const anySelected = () => selectedModelSet().has(model().id)
    return (
      <Show
        when={model().versions.length > 1}
        fallback={
          <Show when={model().versions[0]}>
            {(version) => (
              <Version model={model()} version={version()} grouped={false} />
            )}
          </Show>
        }
      >
        <ProductListRow
          ref={(button) => register(modelKey(model()), button)}
          tabIndex={tabStop() === modelKey(model()) ? 0 : -1}
          leading={<RowIcon />}
          action={<RowMenu modelId={model().id} name={model().name} />}
          title={
            <span
              class="dinkster-model-name"
              data-tooltip-label={props.factsLine === true ? model().name : undefined}
              data-tooltip-visible-label={props.factsLine === true ? '' : undefined}
            >
              {model().name}
            </span>
          }
          description={[
            model().facts ?? (props.hideKind === true ? '' : model().kind),
            installed() < model().versions.length ? strings.modelInstalled
              .replace('{installed}', String(installed()))
              .replace('{total}', String(model().versions.length)) : '',
          ]
            .filter(Boolean)
            .join(props.factsLine === true ? ', ' : ' - ')}
          trailing={
            props.checkSelected === true && anySelected() ? (
              <CheckMark />
            ) : (
              <span class="dinkster-model-size">
                {strings.modelVersions.replace(
                  '{count}',
                  String(model().versions.length),
                )}
              </span>
            )
          }
          expanded={open()}
          onToggle={(expanded) =>
            setExpandedModels((previous) => {
              const next = new Set(previous)
              if (expanded) next.add(model().id)
              else next.delete(model().id)
              return next
            })
          }
        >
          <ProductList label={model().name} variant="grouped">
            <For each={model().versions}>
              {(version) => (
                <Version model={model()} version={version} grouped />
              )}
            </For>
          </ProductList>
        </ProductListRow>
      </Show>
    )
  }
  const observeSentinel = (element: HTMLDivElement) => {
    const checkScroll = () => {
      if (!hasMore()) return
      const rect = element.getBoundingClientRect()
      const viewHeight = typeof window === 'undefined' ? 800 : window.innerHeight || 800
      if (rect.top <= viewHeight + 300) loadMore()
    }
    let observer: IntersectionObserver | undefined
    if (typeof IntersectionObserver !== 'undefined') {
      observer = new IntersectionObserver((entries) => {
        if (entries.some((entry) => entry.isIntersecting)) loadMore()
      }, { rootMargin: '300px 0px' })
      observer.observe(element)
    }
    let scroller: HTMLElement | null = element.parentElement
    while (scroller && scroller !== document.body) {
      const overflowY = getComputedStyle(scroller).overflowY
      if (overflowY === 'auto' || overflowY === 'scroll') break
      scroller = scroller.parentElement
    }
    scroller?.addEventListener('scroll', checkScroll, { passive: true })
    onCleanup(() => {
      observer?.disconnect()
      scroller?.removeEventListener('scroll', checkScroll)
    })
  }
  return (
    <div class="dinkster-models" onFocusIn={focus} onKeyDown={move}>
      <ProductList label={props.label} variant="plain">
        <For each={renderedModels()}>{(model) => <Model model={model} />}</For>
      </ProductList>
      <Show when={hasMore()}>
        <div ref={observeSentinel} aria-hidden="true" />
      </Show>
    </div>
  )
}
