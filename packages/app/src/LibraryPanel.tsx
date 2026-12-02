import { createEffect, createMemo, createSignal, createUniqueId, For, onCleanup, Show, untrack, type JSX } from 'solid-js'
import type { ConnectionStatus } from '@dinkster/client'
import type { CollectionEntry, CollectionSource, MessageParams } from '@dinkster/core'
import { copyText, declaredButtonIcon, ProductSegmented } from '@dinkster/ui'
import { CollectionPanel, type CollectionPanelState } from './CollectionPanel.js'
import { initialsOf } from './collections.js'
import { useAppMessage } from './locale.js'
import { ProductSelect } from './ProductSelect.js'
import { BlueprintIcon, ProductButton, ProductConfirmationDialog, ProductIcon, ProductList, ProductListRow, ProductTextInput } from '@dinkster/ui'
import { ProductEmptyState } from './ProductSurfaces.js'
import { ProductMenu } from '@dinkster/ui'
import Download from 'lucide-solid/icons/download'
import Ellipsis from 'lucide-solid/icons/ellipsis'
import Workflow from 'lucide-solid/icons/workflow'
import Trash2 from 'lucide-solid/icons/trash-2'
import { ProductIconButton } from '@dinkster/ui'
import { activeProjectId } from './projects.js'
import { LIBRARY_CARD_DRAG_TYPE, type LibraryCardDrag } from './library-card-drag.js'
import { isDinksterPack } from './pack-display.js'

const DIRECT_LIBRARY_SOURCES = new Set(['packs', 'templates', 'workflows', 'blueprints', 'boards', 'models'])
const ACTIVITY_SOURCES = new Set(['history', 'runs'])
type LibraryMessage = (key: string, params?: MessageParams) => string

interface LibraryBackendContext {
  readonly label: string
  readonly protocol: 'dinkster' | 'v1'
  readonly status: ConnectionStatus
}

export interface LibraryPanelProps {
  readonly sources: readonly CollectionSource[]
  readonly models?: (() => JSX.Element) | undefined
  readonly modelsFocus?: object | undefined
  readonly blueprintsFocus?: object | undefined
  readonly onImportBlueprints?: (() => void) | undefined
  readonly onImportWorkflows?: (() => void) | undefined
  readonly onSourceChange?: (id: string) => void
  readonly backend: () => LibraryBackendContext
  readonly refreshTick?: () => number
  readonly catalogRecovery?: JSX.Element
  readonly onActivate?: (sourceId: string, entry: CollectionEntry) => void
  /** Entry actions; a blueprint's rename carries the new name as `value`. */
  readonly onAction?: (sourceId: string, entry: CollectionEntry, actionId: string, value?: string) => void | boolean | Promise<boolean | void>
  readonly sourceActions?: readonly { sourceId: string; id: string; label: string }[]
  readonly onSourceAction?: (sourceId: string, actionId: string, owner?: string) => void
}

function LibrarySourceControl(props: {
  readonly sources: readonly Pick<CollectionSource, 'id' | 'label'>[]
  readonly segmented?: boolean
  readonly selectedId: () => string
  readonly select: (id: string) => void
  readonly message: LibraryMessage
}) {
  let controls: HTMLDivElement | undefined
  const selectAt = (index: number): void => {
    const source = props.sources[index]
    if (source === undefined) return
    props.select(source.id)
    queueMicrotask(() => controls?.querySelectorAll<HTMLButtonElement>('[data-testid="collection-source"]')[index]?.focus())
  }
  const move = (event: KeyboardEvent, index: number): void => {
    let next: number | undefined
    if (event.key === 'Home') next = 0
    else if (event.key === 'End') next = props.sources.length - 1
    else if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') next = (index - 1 + props.sources.length) % props.sources.length
    else if (event.key === 'ArrowRight' || event.key === 'ArrowDown') next = (index + 1) % props.sources.length
    if (next === undefined) return
    event.preventDefault()
    selectAt(next)
  }
  return (
    <Show when={props.sources.length > 1}>
      <div class="library-source-tabs" role="group" aria-label={props.message('library.source.collections')} ref={controls}>
        <For each={props.sources}>
          {(source, index) => (
            <button
              type="button"
              class="library-source"
              data-testid="collection-source"
              data-source={source.id}
              data-family={DIRECT_LIBRARY_SOURCES.has(source.id) ? 'library' : 'activity'}
              aria-pressed={source.id === props.selectedId()}
              tabindex={source.id === props.selectedId() ? '0' : '-1'}
              onClick={() => props.select(source.id)}
              onKeyDown={(event) => move(event, index())}
            >
              {source.label}
            </button>
          )}
        </For>
      </div>
      <Show when={props.segmented} fallback={<ProductSelect
        class="library-source-select"
        testId="library-source-select"
        ariaLabel={props.message('library.source.collection')}
        selectedId={props.selectedId()}
        options={props.sources.map((source) => ({ id: source.id, label: source.label, value: source.id }))}
        onSelect={(option) => props.select(option.value)}
      />}>
        <div class="library-source-segmented">
          <ProductSegmented
            label={props.message('library.source.collection')}
            value={props.selectedId()}
            options={props.sources.map((source) => ({ value: source.id, label: source.label }))}
            onChange={props.select}
          />
        </div>
      </Show>
    </Show>
  )
}

function LibraryDetailRail(props: {
  readonly entry: CollectionEntry | undefined
  readonly sourceId: string
  readonly message: LibraryMessage
  readonly onAction?: (sourceId: string, entry: CollectionEntry, actionId: string) => void
}) {
  const [armedDelete, setArmedDelete] = createSignal(false)
  let rail: HTMLElement | undefined
  let armTimer: ReturnType<typeof setTimeout> | undefined
  onCleanup(() => { if (armTimer !== undefined) clearTimeout(armTimer) })
  createEffect(() => {
    const selection = `${props.sourceId}:${props.entry?.id ?? ''}`
    if (armTimer !== undefined) clearTimeout(armTimer)
    armTimer = undefined
    setArmedDelete(false)
    queueMicrotask(() => {
      if (`${props.sourceId}:${props.entry?.id ?? ''}` === selection && rail !== undefined) rail.scrollTop = 0
    })
  })
  const runAction = (entry: CollectionEntry, actionId: string): void => {
    if (actionId === 'delete' && !armedDelete()) {
      setArmedDelete(true)
      if (armTimer !== undefined) clearTimeout(armTimer)
      armTimer = setTimeout(() => setArmedDelete(false), 4000)
      return
    }
    if (armTimer !== undefined) clearTimeout(armTimer)
    armTimer = undefined
    setArmedDelete(false)
    props.onAction?.(props.sourceId, entry, actionId)
  }
  return (
    <aside
      class="library-detail-rail"
      data-testid="library-detail-rail"
      data-selected={props.entry !== undefined}
      aria-label={props.message('library.detail.selected')}
      ref={(element) => { rail = element }}
    >
      <Show
        when={props.entry}
        keyed
        fallback={<ProductEmptyState title={props.message('library.detail.empty.title')} />}
      >
        {(entry) => (
          <>
            <header class="library-detail-header">
              <Show when={props.sourceId !== 'packs' || !isDinksterPack(entry.id)}>
              <span class="library-detail-initials" aria-hidden="true">
                <Show when={props.sourceId === 'blueprints'} fallback={props.sourceId === 'packs' ? entry.title.charAt(0).toUpperCase() : initialsOf(entry.title)}>
                  <ProductIcon icon={BlueprintIcon} />
                </Show>
              </span>
              </Show>
              <span>
                <strong>{entry.title}</strong>
                <Show when={entry.subtitle}>{(subtitle) => <small>{subtitle()}</small>}</Show>
              </span>
              <Show when={entry.diagnostics}>{(diagnostics) => <ProductMenu
                icon={Ellipsis} iconOnly fill="quiet" label={props.message('library.detail.actions')}
                items={[{ label: props.message('library.detail.copy'), onSelect: () => { void copyText(diagnostics()) } }]}
              />}</Show>
            </header>
            <Show when={entry.description}>{(description) => <p>{description()}</p>}</Show>
            <Show when={(entry.badges ?? []).length > 0}>
              <div class="library-detail-badges" aria-label={props.message('library.detail.attributes')}>
                <For each={entry.badges}>{(badge) => <span>{badge}</span>}</For>
              </div>
            </Show>
            <Show when={(entry.details ?? []).length > 0}>
              <dl class="library-detail-facts">
                <For each={entry.details}>
                  {(detail) => <><dt aria-description={detail.title}>{detail.label}</dt><dd aria-description={detail.title}>{detail.text}</dd></>}
                </For>
              </dl>
            </Show>
            <Show when={(entry.actions ?? []).length > 0}>
              <div class="library-detail-actions">
                <For each={entry.actions}>
                  {(action) => props.sourceId === 'blueprints'
                    ? <ProductButton
                        icon={declaredButtonIcon(action.icon)}
                        data-testid="library-detail-action"
                        data-action={action.id}
                        {...(action.id === 'remove' ? { intent: 'remove' as const } : {})}
                        onClick={() => runAction(entry, action.id)}
                      >
                        {action.label}
                      </ProductButton>
                    : (
                    <ProductButton
                      data-testid="library-detail-action"
                      data-action={action.id}
                      intent={action.id === 'delete' ? 'remove' : 'add'}
                      aria-pressed={action.id === 'delete' ? armedDelete() : undefined}
                      onClick={() => runAction(entry, action.id)}
                    >
                      <Show when={declaredButtonIcon(action.icon)}>{(icon) => <ProductIcon icon={icon()} />}</Show>
                      {action.id === 'delete' && armedDelete() ? props.message('library.action.confirmDelete') : action.label}
                    </ProductButton>
                  )}
                </For>
              </div>
            </Show>
          </>
        )}
      </Show>
    </aside>
  )
}

function DirectLibraryState(props: { readonly state: CollectionPanelState; readonly backend: LibraryBackendContext; readonly message: LibraryMessage; readonly onImportBlueprints?: (() => void) | undefined; readonly onImportWorkflows?: (() => void) | undefined }) {
  const source = () => props.state.sourceLabel.toLocaleLowerCase()
  if (props.state.kind === 'loading') {
    return <ProductEmptyState tone="loading" title={props.message('library.state.loading.title', { source: source() })} />
  }
  if (props.state.kind === 'no-match') {
    return <ProductEmptyState title={props.message('library.state.noMatch.title', { source: source() })} />
  }
  if (props.state.kind === 'no-compatible') {
    return <ProductEmptyState title={props.message('library.state.noCompatible.title')} />
  }
  if (props.state.sourceLabel === 'Packs') {
    return <ProductEmptyState title={props.message('library.state.noPacks.title')} />
  }
  if (props.state.sourceLabel === 'Templates') {
    return <ProductEmptyState title={props.message('library.state.noTemplates.title')} />
  }
  if (props.state.sourceLabel === 'Blueprints') {
    return <ProductEmptyState title={props.message('library.state.noBlueprints.title')} action={props.onImportBlueprints
      ? <ProductButton density="panel" icon={BlueprintIcon} onClick={props.onImportBlueprints}>{props.message('projectImport.open')}</ProductButton> : undefined} />
  }
  if (props.state.sourceLabel === 'Boards') {
    return props.backend.protocol === 'v1'
      ? <ProductEmptyState title={props.message('library.state.savedBoardsUnavailable.title')} />
      : <ProductEmptyState title={props.message('library.state.noSavedBoards.title')} />
  }
  if (props.backend.protocol === 'v1') {
    return <ProductEmptyState title={props.message('library.state.savedWorkflowsUnavailable.title')} />
  }
  return <ProductEmptyState title={props.message('library.state.noSavedWorkflows.title')} action={props.onImportWorkflows
    ? <ProductButton density="panel" icon={Workflow} onClick={props.onImportWorkflows}>{props.message('projectImport.open')}</ProductButton> : undefined} />
}

function ActivityState(props: { readonly state: CollectionPanelState; readonly backend: LibraryBackendContext; readonly message: LibraryMessage }) {
  const durable = props.state.sourceLabel === 'Runs'
  const noun = () => props.message(durable ? 'library.activity.durableRuns' : 'library.activity.localSnapshots')
  if (props.state.kind === 'loading') {
    return <ProductEmptyState tone="loading" title={props.message('library.state.loading.title', { source: noun() })} />
  }
  if (props.state.kind === 'no-match') {
    return <ProductEmptyState title={props.message('library.state.noMatch.title', { source: noun() })} />
  }
  if (durable && props.backend.protocol === 'v1') {
    return <ProductEmptyState title={props.message('library.state.durableRunsUnavailable.title')} />
  }
  return <ProductEmptyState title={props.message('library.state.none.title', { source: noun() })} />
}

function inheritedState(state: CollectionPanelState, message: LibraryMessage) {
  return <ProductEmptyState
    tone={state.kind === 'loading' ? 'loading' : 'empty'}
    title={state.kind === 'loading'
      ? message('library.inherited.loading')
      : state.kind === 'no-match'
          ? message('library.inherited.noMatches')
          : state.kind === 'no-compatible'
            ? message('library.inherited.noCompatible')
            : message('library.inherited.empty')}
  />
}

export function LibraryPanel(props: LibraryPanelProps) {
  const message = useAppMessage()
  const project = activeProjectId()
  const [sourceId, setSourceId] = createSignal(props.sources[0]?.id ?? '')
  const [transitionSourceId, setTransitionSourceId] = createSignal<string>()
  const transitionId = createUniqueId()
  const transitionResultsId = `library-transition-results-${transitionId}`
  const transitionDescriptionId = `library-transition-description-${transitionId}`
  const sourceHasItems = new Map<string, boolean>()
  const settleTimers = new Set<ReturnType<typeof setTimeout>>()
  let panelRoot: HTMLDivElement | undefined
  let displayedSourceId: string | undefined
  let selectCollection: (id: string) => void = () => {}
  let requestSequence = 0
  let latestFirstPageRequest = 0
  const afterCollectionSettles = (action: () => void): void => {
    const timer = setTimeout(() => {
      settleTimers.delete(timer)
      action()
    }, 0)
    settleTimers.add(timer)
  }
  const settleFirstPage = (settledSourceId: string, requestId: number, hasItems: boolean, aborted: boolean): void => {
    if (requestId !== latestFirstPageRequest || aborted) return
    sourceHasItems.set(settledSourceId, hasItems)
    afterCollectionSettles(() => {
      if (sourceId() !== settledSourceId || requestId !== latestFirstPageRequest) return
      displayedSourceId = settledSourceId
      if (transitionSourceId() === settledSourceId) setTransitionSourceId(undefined)
    })
  }
  // A saved blueprint is renamed in its own row and removed through a
  // confirmation; both reach the host as ordinary entry actions.
  const [renamingId, setRenamingId] = createSignal<string>()
  const [removing, setRemoving] = createSignal<CollectionEntry>()
  const [removalPending, setRemovalPending] = createSignal(false)
  const [removalError, setRemovalError] = createSignal<string>()
  const cancelRemoval = (): void => {
    if (!removalPending()) setRemoving(undefined)
  }
  const confirmRemoval = async (): Promise<void> => {
    const entry = removing()
    if (entry === undefined || removalPending()) return
    setRemovalPending(true)
    setRemovalError(undefined)
    try {
      const removed = await props.onAction?.('blueprints', entry, 'remove')
      if (removed === false) setRemovalError(message('library.blueprint.remove.failed', { name: entry.title }))
      else setRemoving(undefined)
    } catch {
      setRemovalError(message('library.blueprint.remove.failed', { name: entry.title }))
    } finally {
      setRemovalPending(false)
    }
  }
  const entryAction = (actionSourceId: string, entry: CollectionEntry, actionId: string): void => {
    if (actionSourceId === 'blueprints' && actionId === 'rename') return void setRenamingId(entry.id)
    if (actionSourceId === 'blueprints' && actionId === 'remove') {
      if (removalPending()) return
      setRemovalError(undefined)
      setRemoving(entry)
      return
    }
    props.onAction?.(actionSourceId, entry, actionId)
  }
  const titleEditor = (entry: CollectionEntry) => {
    if (sourceId() !== 'blueprints' || renamingId() !== entry.id) return undefined
    const finish = (input: HTMLInputElement, keep: boolean): void => {
      setRenamingId(undefined)
      const name = input.value.trim()
      if (keep && name !== '' && name !== entry.title) props.onAction?.('blueprints', entry, 'rename', name)
    }
    return <ProductTextInput
      data-testid="library-rename-input"
      value={entry.title}
      aria-label={message('library.blueprint.rename', { name: entry.title })}
      ref={(input) => queueMicrotask(() => { input.focus(); input.select() })}
      onClick={(event) => event.stopPropagation()}
      onKeyDown={(event) => {
        event.stopPropagation()
        if (event.key === 'Enter') finish(event.currentTarget, true)
        if (event.key === 'Escape') finish(event.currentTarget, false)
      }}
      onBlur={(event) => { if (renamingId() === entry.id) finish(event.currentTarget, false) }}
    />
  }
  const panelSources = createMemo(() => props.sources.map((source): CollectionSource => ({
    ...source,
    page: async (request) => {
      const requestId = ++requestSequence
      if (request.cursor === undefined) latestFirstPageRequest = requestId
      try {
        const page = await source.page(request)
        if (request.cursor === undefined) settleFirstPage(source.id, requestId, page.items.length > 0, request.signal?.aborted === true)
        return page
      } catch (error) {
        if (request.cursor === undefined) settleFirstPage(source.id, requestId, false, request.signal?.aborted === true)
        throw error
      }
    },
  })))
  createEffect(() => {
    if (!(props.models && sourceId() === 'models') && !props.sources.some((source) => source.id === sourceId())) {
      setSourceId(props.sources[0]?.id ?? '')
      setTransitionSourceId(undefined)
    }
  })
  createEffect(() => {
    if (props.modelsFocus === undefined || !props.models) return
    setSourceId('models')
    setTransitionSourceId(undefined)
  })
  createEffect(() => {
    if (props.blueprintsFocus === undefined) return
    untrack(() => selectSource('blueprints', selectCollection))
  })
  const sourceLabel = () => sourceId() === 'models' ? message('library.models.title') : props.sources.find((source) => source.id === sourceId())?.label ?? 'library'
  const directSource = () => DIRECT_LIBRARY_SOURCES.has(sourceId())
  const activitySource = () => ACTIVITY_SOURCES.has(sourceId())
  const transitioning = () => transitionSourceId() === sourceId()
  const transitionState = (): CollectionPanelState => ({ kind: 'loading', query: '', sourceLabel: sourceLabel() })
  const selectSource = (id: string, select: (id: string) => void): void => {
    if (id !== sourceId()) {
      const displayed = displayedSourceId ?? sourceId()
      setTransitionSourceId(sourceHasItems.get(displayed) === true ? id : undefined)
      setSourceId(id)
    }
    select(id)
  }
  createEffect(() => {
    if (!transitioning()) return
    const search = panelRoot?.querySelector<HTMLInputElement>('.collection-search-field input[role="combobox"]')
    if (search === undefined || search === null) return
    const previousControls = search.getAttribute('aria-controls')
    const previousDescription = search.getAttribute('aria-describedby')
    const previousResults = previousControls === null ? null : document.getElementById(previousControls)
    const previousResultsHidden = previousResults?.getAttribute('aria-hidden') ?? null

    search.setAttribute('aria-controls', transitionResultsId)
    search.setAttribute('aria-describedby', transitionDescriptionId)
    search.removeAttribute('aria-activedescendant')
    if (previousResults !== null && panelRoot?.contains(previousResults) === true) previousResults.setAttribute('aria-hidden', 'true')

    onCleanup(() => {
      if (search.getAttribute('aria-controls') === transitionResultsId) {
        if (previousControls === null) search.removeAttribute('aria-controls')
        else search.setAttribute('aria-controls', previousControls)
      }
      if (search.getAttribute('aria-describedby') === transitionDescriptionId) {
        if (previousDescription === null) search.removeAttribute('aria-describedby')
        else search.setAttribute('aria-describedby', previousDescription)
      }
      if (previousResults !== null && panelRoot?.contains(previousResults) === true) {
        if (previousResultsHidden === null) previousResults.removeAttribute('aria-hidden')
        else previousResults.setAttribute('aria-hidden', previousResultsHidden)
      }
    })
  })
  onCleanup(() => {
    for (const timer of settleTimers) clearTimeout(timer)
  })
  return (
    <div
      class="library-panel"
      data-testid="library-overlay"
      data-source={sourceId()}
      data-source-loading={transitioning() ? 'true' : undefined}
      aria-busy={transitioning()}
      ref={(element) => { panelRoot = element }}
    >
      <div class="library-backend-context" data-status={props.backend().status}>
        <span>{message('library.backend')}</span>
        <strong>{props.backend().label}</strong>
        <span role="status">{props.backend().protocol === 'dinkster' ? 'Dinkster' : 'ComfyUI'} - {props.backend().status}</span>
      </div>
      <Show when={props.models}>
        <div class="library-collection-control">
          <LibrarySourceControl
            sources={[...props.sources, { id: 'models', label: message('library.models.title') }]}
            selectedId={sourceId}
            segmented
            select={(id) => {
              props.onSourceChange?.(id)
              if (id === 'models') {
                setTransitionSourceId(undefined)
                setSourceId(id)
              } else if (sourceId() === 'models') {
                setSourceId(id)
                selectCollection(id)
              } else selectSource(id, selectCollection)
            }}
            message={message}
          />
        </div>
      </Show>
      <div class="library-collection-body" hidden={sourceId() === 'models'}>
      <CollectionPanel
        sources={panelSources()}
        sourceRail={({ selectedId, select }) => {
          selectCollection = select
          return <Show when={!props.models}><LibrarySourceControl
          sources={props.sources}
          selectedId={selectedId}
          select={(id) => selectSource(id, select)}
          message={message}
        /></Show>
        }}
        toolbarActions={(id) => {
          const onImport = id === 'blueprints' ? props.onImportBlueprints : id === 'workflows' ? props.onImportWorkflows : undefined
          return onImport ? <ProductIconButton icon={Download} label={message('projectImport.open')} onClick={onImport} /> : undefined
        }}
        modeKey="dinkster.library.view.v1"
        groupPacks={sourceId() === 'packs'}
        pageSize={sourceId() === 'packs' ? Number.MAX_SAFE_INTEGER : 24}
        searchLabel={message('library.search', { source: sourceLabel().toLocaleLowerCase() })}
        searchPlaceholder={message('library.search', { source: sourceLabel().toLocaleLowerCase() })}
        renderState={(state) => sourceId() === 'packs' && props.catalogRecovery !== undefined
          ? props.catalogRecovery
          : directSource()
          ? <DirectLibraryState state={state} backend={props.backend()} message={message} onImportBlueprints={props.onImportBlueprints} onImportWorkflows={props.onImportWorkflows} />
          : activitySource()
            ? <ActivityState state={state} backend={props.backend()} message={message} />
            : inheritedState(state, message)}
        detailRail={(entry) => transitioning()
          ? <div class="library-source-transition" data-testid="library-source-transition">
              <div
                id={transitionResultsId}
                class="library-source-transition-results"
                role="listbox"
                aria-label={message('library.results', { source: sourceLabel() })}
                aria-busy="true"
              />
              <div id={transitionDescriptionId} class="library-source-transition-description">
                {directSource()
                  ? <DirectLibraryState state={transitionState()} backend={props.backend()} message={message} />
                  : activitySource()
                    ? <ActivityState state={transitionState()} backend={props.backend()} message={message} />
                  : <div role="status">{inheritedState(transitionState(), message)}</div>}
              </div>
            </div>
          : directSource() || activitySource()
            ? <LibraryDetailRail
                entry={entry}
                sourceId={sourceId()}
                message={message}
                onAction={entryAction}
              />
            : undefined}
        {...(props.refreshTick ? { refreshTick: props.refreshTick } : {})}
        {...(props.onActivate ? { onActivate: props.onActivate } : {})}
        onAction={entryAction}
        titleEditor={titleEditor}
        drag={{
          enabled: (entry, owner) => (sourceId() === 'workflows' || sourceId() === 'blueprints') &&
            props.backend().protocol === 'dinkster' && owner !== undefined && entry.owner === owner &&
            activeProjectId() === project,
          start: (entry, event, owner) => {
            if (!event.dataTransfer || owner === undefined) { event.preventDefault(); return }
            const data: LibraryCardDrag = { project, owner, kind: sourceId() === 'blueprints' ? 'blueprint' : 'workflow',
              recordId: entry.id, name: entry.title }
            event.dataTransfer.setData(LIBRARY_CARD_DRAG_TYPE, JSON.stringify(data))
            event.dataTransfer.effectAllowed = 'copy'
          },
        }}
        entryFallback={(entry) => sourceId() === 'packs' ? <span class="collection-initials" aria-hidden="true">{entry.title.charAt(0).toUpperCase()}</span>
          : sourceId() === 'blueprints' ? <ProductIcon icon={BlueprintIcon} />
          : sourceId() === 'workflows' ? <ProductIcon icon={Workflow} /> : undefined}
        {...(props.sourceActions ? { sourceActions: props.sourceActions } : {})}
        {...(props.onSourceAction ? { onSourceAction: props.onSourceAction } : {})}
      />
      </div>
      <Show when={sourceId() === 'models'}>{props.models?.()}</Show>
      <Show when={removing()}>
        {(entry) => (
          <ProductConfirmationDialog
            title={message('library.blueprint.remove.title', { name: entry().title })}
            consequence={message('library.blueprint.remove.consequence')}
            actionIcon={Trash2} actionLabel={message('library.blueprint.remove.confirm')}
            intent="remove"
            pending={removalPending()}
            error={removalError()}
            onCancel={cancelRemoval}
            onConfirm={() => { void confirmRemoval() }}
          >
            <ProductList label={entry().title} variant="grouped">
              <ProductListRow title={entry().title} description={entry().subtitle} leading={<ProductIcon icon={BlueprintIcon} />} />
            </ProductList>
          </ProductConfirmationDialog>
        )}
      </Show>
    </div>
  )
}
