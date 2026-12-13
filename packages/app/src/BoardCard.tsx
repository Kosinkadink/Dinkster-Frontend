import { diag, documentResolver, exposedKey, isAssetWidgetInput, isComboWidgetInput, jsonSameValue, semanticDesignTokens, t, type BoardMediaItem, type BoardCardItem, type CommandOutcome, type ControllerMode, type ExecutionRef, type Json, type WorkflowDocument } from '@dinkster/core'
import { placeFloatingSurface } from '@dinkster/core/floating-surface'
import { CanvasSeedModeIcon, ProductBoardCard, ProductBoardPresence, ProductButton } from '@dinkster/ui'
import { For, Show, batch, createEffect, createMemo, createSignal, createUniqueId, on, onCleanup } from 'solid-js'
import { Portal } from 'solid-js/web'
import { createStore, reconcile } from 'solid-js/store'
import { LIBRARY_SCOPE, type AppState, type Backend } from './app-state.js'
import { ExposedParameterInput, ExposedParameterRow, isBooleanParameter } from './AppView.js'
import { ExposedAssetField } from './ExposedAssetField.js'
import { ExposedMultiChoiceField } from './ExposedMultiChoiceField.js'
import { ExposedWidgetEditorField, exposedEditorField, exposedInlineEditor, type ExposedWidgetEditorSession } from './ExposedWidgetEditorField.js'
import { AppWidgetPreview } from './AppWidgetPreview.js'
import { ControllerModeMenu } from './ControllerModeMenu.js'
import { executionStatusLabel } from './ExecutionActivityCard.js'
import { appViewWidgetPresentation, buildParamRows, parameterValueEditable, type ParamRow } from './app-view-rows.js'
import { applyCardInputs, boardTakeValues, cardEditorWrites, cardInputAcceptsMedia, type BoardEntry } from './board-workspace.js'
import { ProductNotice } from './ProductForm.js'
import { ProductSelect, type ProductSelectOption } from './ProductSelect.js'
import { createComboChoices } from './editors/ComboEditorImplementation.js'
import { useSignal } from './solid-adapter.js'
import { useAppMessage } from './locale.js'
import { actorLabel, type RemotePresence } from './collab-presence.js'
import { widgetCommitError } from './widget-commit.js'
import type { ExecutionState, HistoryRunRecord } from '@dinkster/client'

type LiveRow = Extract<ParamRow, { kind: 'live' }>

export const boardCardStatusLabel = (preparing: boolean, run?: ExecutionState): string =>
  preparing ? 'Preparing' : run ? executionStatusLabel(run.status) : 'Not run'

function BoardCardInput(props: {
  readonly row: LiveRow
  readonly backend: Backend
  readonly app: AppState
  readonly commit: (row: LiveRow, value: Json) => boolean
  readonly openEditor: (row: LiveRow) => ExposedWidgetEditorSession
  readonly onMode: (row: LiveRow, mode: ControllerMode) => boolean
}) {
  const labelId = `board-input-${createUniqueId()}`
  const message = useAppMessage()
  const [error, setError] = createSignal<string>()
  const [modeOpen, setModeOpen] = createSignal(false)
  const mode = () => props.row.node.controllers?.[props.row.valueKey] ?? props.row.spec?.controllerInitial ?? 'randomize'
  let modeButton!: HTMLButtonElement
  let menu!: HTMLDivElement
  const closeMode = (focus = false) => {
    setModeOpen(false)
    if (focus) modeButton.focus()
  }
  createEffect(() => {
    if (!modeOpen()) return
    const place = () => {
      if (!modeOpen() || !menu) return
      const placement = placeFloatingSurface({
        surface: { width: menu.offsetWidth, height: menu.scrollHeight }, anchor: modeButton.getBoundingClientRect(),
        bounds: { left: 0, top: 0, right: window.innerWidth, bottom: window.innerHeight }, direction: 'block',
        margin: semanticDesignTokens.space[4], gap: semanticDesignTokens.space[4],
      })
      menu.style.left = `${placement.left}px`
      menu.style.top = `${placement.top}px`
      menu.style.maxHeight = `${placement.maxHeight}px`
    }
    const outside = (event: PointerEvent) => {
      if (!menu.contains(event.target as Node) && !modeButton.contains(event.target as Node)) closeMode()
    }
    const keydown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); closeMode(true) }
      else if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) {
        event.preventDefault()
        const items = [...menu.querySelectorAll<HTMLButtonElement>('[role="menuitemradio"]')]
        const current = items.indexOf(document.activeElement as HTMLButtonElement)
        const index = event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1
          : (current + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length
        items[index]?.focus()
      } else if (event.key === 'Tab') closeMode()
    }
    queueMicrotask(() => {
      if (!modeOpen()) return
      place()
      menu.querySelector<HTMLButtonElement>('[aria-checked="true"]')?.focus()
    })
    document.addEventListener('pointerdown', outside, true)
    window.addEventListener('keydown', keydown)
    window.addEventListener('resize', place)
    onCleanup(() => {
      document.removeEventListener('pointerdown', outside, true)
      window.removeEventListener('keydown', keydown)
      window.removeEventListener('resize', place)
    })
  })
  let live = true
  onCleanup(() => { live = false })
  let sessionCurrent = () => false
  const choiceSpec = createMemo(() => props.row.spec, undefined, {
    equals: (previous, next) => JSON.stringify(previous) === JSON.stringify(next),
  })
  const choices = createMemo(() => choiceSpec() && createComboChoices({
    spec: choiceSpec()!, initial: undefined, tick: props.app.backendsTick,
    client: () => props.backend.scopedClient, commitPending: () => false, loadOnMount: false,
    prepareLoad: (refresh) => {
      const row = props.row
      const backend = props.backend
      const authority = backend.scopedClient.remoteChoiceAuthority()
      const session = sessionCurrent
      const current = () => live && session() && props.row === row && props.backend === backend &&
        props.app.backends.get().includes(backend) && backend.scopedClient.remoteChoiceAuthority() === authority
      const control = refresh ? choiceSpec()?.remote?.controlAfterRefresh : undefined
      return { client: backend.scopedClient, complete: (result) => {
        if (control !== undefined && result.length > 0 && current())
          return commit(control === 'first' ? result[0]! : result[result.length - 1]!, current)
      } }
    },
  }))
  const commit = async (value: Json, stillWanted: () => boolean = () => true): Promise<boolean> => {
    if (!live || !stillWanted()) return false
    const spec = props.row.spec!
    const problem = widgetCommitError(props.app.widgetRegistry.kind(spec.widgetType), value, spec)
    setError(problem)
    return problem === undefined && props.commit(props.row, value)
  }
  const options = () => choices()?.availableOptions() ?? []
  const selected = () => options().findIndex((option) => jsonSameValue(option.value, props.row.value))
  const optionId = (value: Json) => `value:${JSON.stringify(value)}`
  const [selectOptions, setSelectOptions] = createStore<ProductSelectOption<Json>[]>([])
  createEffect(() => setSelectOptions(reconcile([
    ...(selected() < 0 ? [{ id: 'stored', label: String(props.row.value ?? ''), value: props.row.value ?? null, disabled: true }] : []),
    ...options().map((option) => ({ id: optionId(option.value), ...option })),
  ], { key: 'id' })))
  const readError = () => {
    const state = choices()?.remote()
    return choiceSpec()?.remote?.refreshButton !== true && (state?.state === 'stale' || state?.state === 'unavailable') ? state.message : undefined
  }
  const input = () => <ExposedParameterInput row={props.row} labelId={labelId} draftScopeId={labelId} onCommit={commit}
    onError={setError} onDraftActive={() => undefined}
    editor={<ExposedWidgetEditorField app={props.app} backend={props.backend} row={props.row} labelId={labelId} open={() => props.openEditor(props.row)} />}
    multiCombo={<ExposedMultiChoiceField app={props.app} row={props.row} backend={props.backend} labelId={labelId}
      captureCurrent={() => {
        const backend = props.backend
        const row = props.row
        return () => live && props.backend === backend && props.row === row && props.app.backends.get().includes(backend)
      }} onCommit={commit} />}
    asset={<ExposedAssetField row={props.row} backend={props.backend} labelId={labelId}
      captureCurrent={() => {
        const backend = props.backend
        const row = props.row
        return () => live && props.backend === backend && props.row === row && props.app.backends.get().includes(backend)
      }} onCommit={commit} />}
    combo={<ProductSelect context="app-view-control" ariaLabelledBy={labelId} selectedId={selected() < 0 ? 'stored' : optionId(props.row.value!)}
      options={selectOptions} onOpen={(current) => { sessionCurrent = current; choices()?.load() }}
      refresh={choiceSpec()?.remote?.refreshButton === true ? {
        label: message('choiceList.refresh'), pendingLabel: message('choiceList.refreshRowPending'), errorLabel: message('choiceList.refreshRowError'),
        pending: choices()?.pending() === true,
        error: choices()?.remote()?.state === 'stale' || choices()?.remote()?.state === 'unavailable',
        onRefresh: () => choices()?.load(true),
      } : undefined}
      onSelectAsync={(option, current) => commit(option.value, current)} />} />
  return <ExposedParameterRow head={<>
      <Show when={isBooleanParameter(props.row)}>{input()}</Show>
      <span id={labelId} class="app-view-label">{props.row.label}</span>
      <Show when={props.row.spec?.controller === 'after_generate'}>
        <span class="dinkster-board-controller"><ProductButton ref={(element) => { modeButton = element }} fill="quiet"
          aria-label={`After run for ${props.row.label}`} aria-haspopup="menu" aria-expanded={modeOpen()}
          onClick={() => setModeOpen((open) => !open)}>
          <CanvasSeedModeIcon mode={mode()} choice={isComboWidgetInput(props.row.item.spec)} />
        </ProductButton></span>
        <Show when={modeOpen()}><Portal><div class="dinkster-root dinkster-board-controller-layer"
          onPointerDown={(event) => event.stopPropagation()} onClick={(event) => event.stopPropagation()}>
          <ControllerModeMenu ref={(element) => { menu = element }} mode={mode()} trigger="after_generate"
            choice={isComboWidgetInput(props.row.item.spec)}
            onMode={(next) => { if (props.onMode(props.row, next)) closeMode(true) }} />
        </div></Portal></Show>
      </Show>
    </>}>
    <Show when={!isBooleanParameter(props.row)}><div data-board-input-key={exposedKey(props.row.entry)}>{input()}</div></Show>
    <Show when={error() ?? readError()}>{(message) => <ProductNotice tone="error">{message()}</ProductNotice>}</Show>
  </ExposedParameterRow>
}

export function BoardCard(props: {
  readonly app: AppState
  readonly entry: BoardEntry
  readonly card: BoardCardItem
  readonly draggedResult?: BoardMediaItem | undefined
  readonly onOpen?: (() => void) | undefined
  readonly onChooseInputs?: (() => void) | undefined
  readonly onInputPosition?: ((key: string, offset: number | undefined, value: () => unknown) => void) | undefined
  readonly onRemove: () => void
}) {
  const message = useAppMessage()
  const backends = useSignal(props.app.backends)
  const tick = useSignal(props.app.backendsTick)
  const backend = () => backends().find((backend) => backend.baseUrl === props.entry.baseUrl && backend.protocol === 'dinkster')
  const registry = createMemo(() => { tick(); return backend()?.registry.get() })
  const remotes = props.entry.shared ? useSignal(props.entry.shared.presence.remotes) : () => new Map<string, RemotePresence>()
  const people = createMemo(() => [...remotes().values()]
    .filter((peer) => peer.actorId !== props.app.collabActorId && peer.identity?.kind === 'human' &&
      jsonSameValue(peer.workflow?.source as unknown as Json, props.card.source as unknown as Json))
    .sort((a, b) => a.enteredAt - b.enteredAt || a.actorId.localeCompare(b.actorId))
    .map((peer) => ({ id: peer.actorId, name: actorLabel(peer.actorId, peer.identity, message),
      initial: peer.identity?.displayName?.trim() ? peer.identity.displayName.slice(0, 1).toUpperCase() : 'G',
    })))
  const presenceSummary = () => {
    const peers = people()
    return peers.length === 1 ? message('board.presence.one', { name: peers[0]!.name })
      : peers.length === 2 ? message('board.presence.two', { name: peers[0]!.name, other: peers[1]!.name })
      : message('board.presence.many', { name: peers[0]?.name ?? '', count: peers.length - 1 })
  }
  const identity = createMemo(() => JSON.stringify([props.entry.id, props.card.id, props.card.kind, props.card.source]))
  const [source, setSource] = createSignal<WorkflowDocument | undefined>(undefined, {
    equals: (previous, next) => JSON.stringify(previous) === JSON.stringify(next),
  })
  const [error, setError] = createSignal<string>()
  const executions = useSignal(props.app.store.executions)
  const submissions = useSignal(props.app.boardCardSubmissions)
  const sectionStatuses = useSignal(props.app.boardSectionCardStatus)
  const runs = createMemo(() => { executions(); return props.app.executionsForBoardCard(props.entry, props.card.id) })
  const latest = () => runs()[0]
  const board = useSignal(props.entry.session.document)
  const recordedJobs = createMemo(() => JSON.stringify(Object.entries(board().runs ?? {})
    .filter(([, run]) => run.card === props.card.id).map(([job]) => job).sort()))
  const [recorded, setRecorded] = createSignal<HistoryRunRecord>()
  const [openRef, setOpenRef] = createSignal<ExecutionRef>()
  createEffect(on([recordedJobs, backend, tick], ([jobs, owner]) => {
    setRecorded(undefined)
    setOpenRef(undefined)
    const ids = JSON.parse(jobs) as string[]
    if (!ids.length || owner?.protocol !== 'dinkster') return
    let current = true
    const invalidate = () => {
      current = false
      setRecorded(undefined)
      setOpenRef(undefined)
    }
    const unsubscribe = owner.connection.status.subscribe(invalidate)
    const unprincipal = owner.connection.principalGeneration.subscribe(invalidate)
    onCleanup(() => { current = false; unsubscribe(); unprincipal() })
    void Promise.all(ids.map((id) => owner.connection.getHistoryRun(id, LIBRARY_SCOPE)))
      .then(async (records) => {
        if (!current || !props.app.backends.get().includes(owner) || !props.app.boards.entries.get().includes(props.entry)) return
        // A missing record may be newer than every readable one; never substitute an older status.
        if (records.some((record, index) => record === undefined || record.scope !== LIBRARY_SCOPE ||
          (record.jobRef ?? record.runId) !== ids[index])) return
        const latest = (records as HistoryRunRecord[]).sort((a, b) =>
          b.submittedAt - a.submittedAt || b.finishedAt - a.finishedAt || b.runId.localeCompare(a.runId))[0]
        setRecorded(latest)
        if (latest) {
          const ref = await props.app.restoreBoardCardRun(props.entry, props.card.id, latest, () => current)
          if (current) setOpenRef(ref)
        }
      }).catch(() => { /* Unreadable history leaves the reserved status empty. */ })
  }))
  const pending = () => submissions().has(props.app.boardCardKey(props.entry, props.card.id))
  const running = () => pending() || runs().some((run) => run.status === 'queued' || run.status === 'running')
  const status = () => {
    const sectionStatus = sectionStatuses().get(props.app.boardCardKey(props.entry, props.card.id))
    if (sectionStatus) return sectionStatus
    if (pending() || latest()?.status === 'queued' || latest()?.status === 'running')
      return boardCardStatusLabel(pending(), latest())
    const last = Object.values(board().runs ?? {}).reverse().find((run) => run.card === props.card.id)
    const document = source()
    const schemas = registry()
    if (last?.values && document && schemas) {
      const values = boardTakeValues(applyCardInputs(document, props.card.values, schemas.resolve, props.card.controllers), schemas.resolve).values
      if (!jsonSameValue(last.values, values)) return 'Changed since run'
    }
    if (recordedJobs() === '[]') return boardCardStatusLabel(false, latest())
    const run = recorded()
    return run === undefined ? '' : executionStatusLabel(run.state === 'failed' ? 'error' : run.state)
  }
  const openRecorded = async () => {
    const record = recorded()
    if (!record) return
    try {
      const ref = await props.app.restoreBoardCardRun(props.entry, props.card.id, record,
        () => live && recorded() === record)
      if (ref) await props.app.openExecutionView(ref)
    } catch { setOpenRef(undefined) }
  }
  let live = true
  onCleanup(() => { live = false })
  const run = async () => {
    setError(undefined)
    try { await props.app.queueBoardCard(props.entry, props.card.id) }
    catch (reason) { if (live) setError(reason instanceof Error ? reason.message : String(reason)) }
  }
  createEffect(on([identity, registry, backend, tick], ([key, schemas, owner], previous) => {
    // Health notifications refresh the source without disposing unchanged controls.
    if (!previous || key !== previous[0] || schemas !== previous[1] || owner !== previous[2]) setSource(undefined)
    setError(undefined)
    if (!schemas) return
    let live = true
    onCleanup(() => { live = false })
    void props.app.boards.loadCardSource(props.entry.id, props.card.id, schemas.resolve, () => live)
      .then((document) => {
        if (!live) return
        props.app.boards.resolveCardInputs(props.entry.id, props.card.id, document, schemas.resolve)
        setSource(document)
      })
      .catch((reason) => {
        if (live) { setSource(undefined); setError(reason instanceof Error ? reason.message : String(reason)) }
      })
  }))
  const projection = createMemo(() => {
    const document = source()
    const schemas = registry()
    if (!document || !schemas) return { rows: [] as readonly ParamRow[] }
    try {
      const snapshot = applyCardInputs(document, props.card.values, schemas.resolve, props.card.controllers)
      return { rows: buildParamRows(snapshot, documentResolver(snapshot, schemas.resolve)) }
    } catch (reason) {
      return { rows: [] as readonly ParamRow[], error: reason instanceof Error ? reason.message : String(reason) }
    }
  })
  const rows = createMemo(() => new Map(projection().rows.map((row) => [exposedKey(row.entry), row])))
  const supported = (row: LiveRow) => row.spec !== undefined &&
    (exposedEditorField(row.spec.widgetType) || ['INT', 'FLOAT', 'STRING', 'LIST', 'BOOLEAN', 'COLOR', 'COMBO', 'MULTI_COMBO', 'ASSET'].includes(row.spec.widgetType))
  const editable = (row: LiveRow) => parameterValueEditable(row) && supported(row)
  const openEditor = (row: LiveRow): ExposedWidgetEditorSession => {
    const owner = backend()!
    const schemas = registry()!
    const document = source()!
    const cardId = props.card.id
    const cardSource = JSON.stringify(props.card.source)
    let values = props.card.values
    let controllers = props.card.controllers
    const authority = owner.scopedClient.remoteChoiceAuthority()
    const snapshot = applyCardInputs(document, values, schemas.resolve, props.card.controllers)
    const tab = props.app.createBoardCardEditorTab(props.entry, cardId, snapshot)
    const current = () => live && source() === document && registry() === schemas && backend() === owner &&
      props.app.backends.get().includes(owner) && props.app.boards.entries.get().includes(props.entry) &&
      board().items[cardId] === props.card && props.card.id === cardId && props.card.controllers === controllers &&
      owner.scopedClient.remoteChoiceAuthority() === authority && JSON.stringify(props.card.source) === cardSource &&
      props.card.values === values && editable(row)
    return { tab, current, dispatchEdit: (invocation): CommandOutcome => batch(() => {
      const refused = (): CommandOutcome => ({ ok: false, diagnostics: [diag('error', 'command', 'board.editor.changed', 'This card field changed. Reopen its editor.')] })
      if (!current()) return refused()
      const prepared = tab.store.prepareDispatch?.(invocation)
      if (!prepared) return refused()
      if (!prepared.ok) return prepared
      const latest = rows().get(exposedKey(row.entry))
      if (latest?.kind !== 'live' || !editable(latest)) return refused()
      const allowed = cardEditorWrites(latest, tab.store.doc, schemas.resolve)
      const next = { ...values }
      for (const patch of prepared.forward) {
        const path = patch.path
        // Materialization is accepted only when replaying these card values reproduces it below.
        if (path.length === 5 && path[0] === 'graphs' && path[1] === row.entry.graphId &&
          path[2] === 'nodes' && path[3] === row.entry.nodeId && path[4] === 'dynamic' && patch.op !== 'remove') continue
        const input = path.length === 6 && path[0] === 'graphs' && path[1] === row.entry.graphId &&
          path[2] === 'nodes' && path[3] === row.entry.nodeId && path[4] === 'values' && typeof path[5] === 'string'
          ? allowed.get(path[5]) : undefined
        if (!input || patch.op === 'remove') return refused()
        next[exposedKey(input)] = prepared.document.graphs[row.entry.graphId]!.nodes[row.entry.nodeId]!.values[path[5] as string]!
      }
      const replay = applyCardInputs(document, next, schemas.resolve, controllers)
      if (!jsonSameValue(replay.graphs[row.entry.graphId]!.nodes[row.entry.nodeId]!.dynamic as unknown as Json,
        prepared.document.graphs[row.entry.graphId]!.nodes[row.entry.nodeId]!.dynamic as unknown as Json)) return refused()
      if (!jsonSameValue(values, next)) {
        const result = props.entry.session.dispatch({ command: 'board.card.inputs', params: { id: cardId, values: next } })
        if (!result.ok) return { ok: false, diagnostics: result.diagnostics }
        const stored = props.entry.session.doc.items[cardId] as BoardCardItem
        values = stored.values
        controllers = stored.controllers
      }
      return prepared.commit()
    }) }
  }
  const commit = (row: LiveRow, value: Json): boolean => {
    const latest = rows().get(exposedKey(row.entry))
    if (!latest || latest.kind !== 'live' || !editable(latest) || !backend() ||
      !props.app.boards.entries.get().includes(props.entry)) return false
    if (jsonSameValue(latest.value, value)) return true
    const result = props.entry.session.dispatch({ command: 'board.card.input', params: {
      id: props.card.id, input: latest.entry, value,
    } })
    if (!result.ok) setError(result.diagnostics.map((diagnostic) => diagnostic.message).join('; '))
    return result.ok
  }
  const chooseMode = (row: LiveRow, mode: ControllerMode): boolean => {
    const latest = rows().get(exposedKey(row.entry))
    if (!latest || latest.kind !== 'live' || !editable(latest) || latest.spec?.controller !== 'after_generate' ||
      !backend() || !props.app.boards.entries.get().includes(props.entry)) return false
    if ((latest.node.controllers?.[latest.valueKey] ?? latest.spec.controllerInitial ?? 'randomize') === mode) return true
    const result = props.entry.session.dispatch({ command: 'board.card.controller', params: {
      id: props.card.id, key: exposedKey(latest.entry), mode,
    } })
    if (!result.ok) setError(result.diagnostics.map((diagnostic) => diagnostic.message).join('; '))
    return result.ok
  }
  return <>
  <ProductBoardPresence people={people()} summary={presenceSummary()} followLabel={message('board.presence.follow')}
    onFollow={source() && backend() ? (id) => { void props.app.followBoardWorkflow(props.entry, props.card.id, id) } : undefined} />
  <ProductBoardCard name={props.card.name} kind={props.card.kind}
    lastRun={status()}
    running={running()} disabled={!source() || !registry() || !!projection().error}
    error={error() ?? projection().error}
    onRun={() => void run()} onStop={() => void props.app.stopBoardCard(props.entry, props.card.id)}
    onOpenLastRun={openRef() ? () => void openRecorded() : undefined}
    onContentHeight={(height) => {
      if (source() && !projection().error && props.card.autoSize === true)
        props.entry.session.dispatch({ command: 'board.card.fit', params: { id: props.card.id, height } })
    }}
    onOpen={props.onOpen} openBlueprint={props.card.source.kind === 'pack'}
    onChooseInputs={props.onChooseInputs} onRemove={props.onRemove}
    onInputPosition={(key, offset) => {
      props.onInputPosition?.(key, offset, () => {
        const row = rows().get(key)
        return row?.kind === 'live' ? row.value : undefined
      })
    }}>
    <For each={[...rows().keys()]}>{(key) => {
      const row = () => rows().get(key)!
      const readable = () => typeof (row() as LiveRow).value === 'string' || typeof (row() as LiveRow).value === 'number'
      const missing = () => (row() as LiveRow).value === undefined && supported(row() as LiveRow)
      const summaryOnly = () => ['core.markdown', 'core.compositor'].includes(appViewWidgetPresentation(row() as LiveRow, props.app.widgetRegistry)?.view.id ?? '')
      return <Show when={row().kind === 'live'} fallback={<p class="dinkster-board-card-error" role="status">{(row() as Extract<ParamRow, { kind: 'stale' }>).reason}</p>}>
        <Show when={editable(row() as LiveRow)} fallback={<ExposedParameterRow head={<span class="app-view-label">{(row() as LiveRow).label}</span>}>
          <Show when={exposedInlineEditor((row() as LiveRow).spec?.widgetType)} fallback={<>
          <Show when={summaryOnly()} fallback={<>
          <Show when={(row() as LiveRow).item.spec.secret === true}>
            <ExposedWidgetEditorField app={props.app} backend={backend()!} row={row() as LiveRow} labelId="" disabled
              open={() => openEditor(row() as LiveRow)} />
          </Show>
          <Show when={isAssetWidgetInput((row() as LiveRow).item.spec)}>
            <ExposedAssetField row={row() as LiveRow} backend={backend()!} labelId="" disabled
              captureCurrent={() => () => false} onCommit={async () => false} />
          </Show>
          <Show when={(row() as LiveRow).item.spec.secret !== true}>
          <p data-board-input-key={key} class="app-view-readonly" data-tooltip-label={supported(row() as LiveRow) && (isAssetWidgetInput((row() as LiveRow).item.spec) || readable() || missing()) ? t((row() as LiveRow).linked ? 'appView.readOnly.linked' : (row() as LiveRow).derived ? 'appView.readOnly.derived' : 'appView.readOnly.unsupported') : undefined}>
            {isAssetWidgetInput((row() as LiveRow).item.spec) ? t((row() as LiveRow).linked ? 'appView.readOnly.linked' : 'appView.readOnly.derived')
              : !supported(row() as LiveRow) ? t('appView.readOnly.unsupported')
                : readable() ? (row() as LiveRow).value as string | number : missing() ? t('appView.value.unset') : t('appView.readOnly.unsupported')}
          </p>
          </Show>
          </>}><AppWidgetPreview row={row() as LiveRow} registry={props.app.widgetRegistry} /></Show>
          </>}><ExposedWidgetEditorField app={props.app} backend={backend()!} row={row() as LiveRow} labelId="" disabled
            open={() => openEditor(row() as LiveRow)} /></Show>
        </ExposedParameterRow>}>
          <div class="dinkster-board-input-target" data-board-result-target={props.draggedResult && cardInputAcceptsMedia(row(), props.draggedResult.asset) ? key : undefined}>
            <BoardCardInput app={props.app} backend={backend()!} row={row() as LiveRow} commit={commit} openEditor={openEditor} onMode={chooseMode} />
          </div>
        </Show>
      </Show>
    }}</For>
  </ProductBoardCard></>
}
