import { BOARD_MAX_NAME, boardMediaKindOf, isAssetRefValue, jsonSameValue, t, type BoardCardSource, type BoardMediaItem, type CollectionEntry, type CollectionSource, type ExecutionRef, type Json } from '@dinkster/core'
import { BlueprintIcon, ProductBoard, ProductBoardResultBar, ProductErrorBanner, type ProductBoardProps, ProductScrollbar } from '@dinkster/ui'
import Images from 'lucide-solid/icons/images'
import X from 'lucide-solid/icons/x'
import Workflow from 'lucide-solid/icons/workflow'
import { createEffect, createMemo, createSignal, onCleanup, onMount, Show, untrack, type Accessor } from 'solid-js'
import { LIBRARY_SCOPE, type AppState, type Backend } from './app-state.js'
import { boardTakeValues, type BoardEntry } from './board-workspace.js'
import { ExecutedImageViewer } from './ExecutedImageViewer.js'
import { CanvasCornerControls, MINIMAP_SWITCHES, type CanvasCornerMenu } from './CanvasChrome.js'
import { boardMinimapGraph, setupMinimapSurface } from './minimap.js'
import { useSignal } from './solid-adapter.js'
import { ASSET_DRAG_TYPE, readAssetDrag } from './asset-browser/drag.js'
import { inspectBoardMedia } from './board-media.js'
import { focusOnArrival, ModalSurface } from './ModalSurface.js'
import { ProductButton } from './ProductControls.js'
import { failureMessage, failureReason } from './request-failure.js'
import { DUPLICATE_BOARD_NAME } from './document-names.js'
import { RequestFailure } from '@dinkster/client'
import { ProductActionFooter } from './ProductForm.js'
import { UploadDestination } from './UploadDestination.js'
import { activeProjectId } from './projects.js'
import { readUploadDestination, saveUploadDestination, type UploadDestinationChoice } from './upload-destination.js'
import { CollectionPanel } from './CollectionPanel.js'
import { boardBlueprintsSource, boardContinuationSources, workflowsSource } from './collections.js'
import { BoardCard, boardCardStatusLabel } from './BoardCard.js'
import { ProductEmptyState } from './ProductSurfaces.js'
import { executionProgress } from './ExecutionActivityCard.js'
import { AssetPicker } from './editors/AssetWidgetEditor.js'
import { LIBRARY_CARD_DRAG_TYPE, readLibraryCardDrag } from './library-card-drag.js'
import { defaultTokens, type WheelNavigationMode } from '@dinkster/canvas'

type Continuation = NonNullable<Parameters<AppState['boards']['placeCard']>[4]>

function BoardViewControls(props: {
  app: AppState
  view: Parameters<ProductBoardProps['viewControls']>[0]
  menu: CanvasCornerMenu | undefined
  onMenu: (menu: CanvasCornerMenu | undefined) => void
  ref: (element: HTMLDivElement) => void
}) {
  const settingsTick = useSignal(props.app.settings.changed)
  const setting = <T,>(id: string): T => (settingsTick(), props.app.settings.get<T>(`canvas.minimap.${id}`))
  const switches = createMemo(() => Object.fromEntries([...MINIMAP_SWITCHES.map((item) => item.id), 'bookmarks']
    .map((id) => [id, setting<boolean>(id)])))
  const items = createMemo(() => props.view.items)
  let canvas!: HTMLCanvasElement
  let minimap: ReturnType<typeof setupMinimapSurface> | undefined
  onMount(() => {
    minimap = setupMinimapSurface({
      canvas,
      scene: items,
      graph: (items) => ({ ...boardMinimapGraph(items), nodeColors: setting<boolean>('nodes'), linkColors: setting<boolean>('nodes') }),
      viewport: () => ({ ...props.view.viewport, canvasWidth: props.view.width, canvasHeight: props.view.height }),
      setViewport: (viewport) => props.view.onViewportChange(viewport),
      tokens: () => defaultTokens,
    })
    onCleanup(() => minimap?.dispose())
  })
  createEffect(() => {
    items(); settingsTick()
    untrack(() => minimap?.paint())
  })
  createEffect(() => {
    props.view.viewport; props.view.width; props.view.height
    minimap?.refreshViewport()
  })
  return <CanvasCornerControls ref={props.ref}
    minimapRef={(element) => { canvas = element }}
    size={setting<string>('size')} minimapVisible={setting<boolean>('visible')} settings={switches()}
    zoom={props.view.zoom} menu={props.menu}
    onToggleMinimap={() => {
      const visible = !setting<boolean>('visible')
      props.app.settings.set('canvas.minimap.visible', visible)
      if (!visible && props.menu === 'minimap') props.onMenu(undefined)
    }}
    onToggleSetting={(id) => props.app.settings.set(`canvas.minimap.${id}`, !setting<boolean>(id))}
    onOpenMenu={props.onMenu} onCloseMenu={() => props.onMenu(undefined)}
    onFit={props.view.onFit} onZoomBy={props.view.onZoomBy} onZoomTo={props.view.onZoomTo}
  />
}

function BoardResultActions(props: {
  app: AppState; entry: BoardEntry; item: Accessor<BoardMediaItem>
  select: (id: string) => void; remove: () => void; actionsRef: (open: () => void) => void
  choose: (kind: 'workflow' | 'blueprint', point: { x: number; y: number },
    continuation: { value: Continuation; source: CollectionSource; current: () => boolean }) => Promise<string | undefined>
  onError: (message: string) => void
}) {
  const backends = useSignal(props.app.backends)
  const tick = useSignal(props.app.backendsTick)
  const executions = useSignal(props.app.store.executions)
  const board = useSignal(props.entry.session.document)
  const backend = () => backends().find((backend) => backend.baseUrl === props.entry.baseUrl && backend.protocol === 'dinkster')
  const take = createMemo(() => Object.values(board().runs ?? {}).find((run) => run.items.includes(props.item().id)))
  const [currentValues, setCurrentValues] = createSignal<Readonly<Record<string, Json>>>()
  createEffect(() => {
    const run = take()
    const card = run && board().items[run.card]
    tick()
    const resolve = backend()?.registry.get()?.resolve
    setCurrentValues(undefined)
    if (!run?.values || !card || (card.kind !== 'workflow' && card.kind !== 'blueprint') || !resolve) return
    let wanted = true
    onCleanup(() => { wanted = false })
    void props.app.boards.loadCard(props.entry.id, card.id, resolve, () => wanted).then((document) => {
      if (wanted) setCurrentValues(boardTakeValues(document, resolve).values)
    }).catch(() => { /* A missing source cannot accept restored values. */ })
  })
  const differences = createMemo(() => {
    const now = currentValues()
    const run = take()
    return now && run?.values ? Object.entries(run.values).flatMap(([key, value]) =>
      jsonSameValue(value, now[key]) ? [] : [{ name: run.names?.[key] ?? key,
        value: typeof value === 'string' ? value : JSON.stringify(value) }]) : []
  })
  const [loaded, setLoaded] = createSignal<{
    continuation: Continuation; sources: Awaited<ReturnType<typeof boardContinuationSources>>
    current: () => boolean
  }>()
  const [openRef, setOpenRef] = createSignal<ExecutionRef>()
  let live = true
  let placing = false
  onCleanup(() => { live = false })
  createEffect(() => {
    const owner = backend()
    const item = props.item()
    tick()
    const registry = owner?.registry.get()
    const snapshot = board()
    const project = activeProjectId()
    let wanted = true
    onCleanup(() => { wanted = false })
    setLoaded(undefined)
    if (owner?.protocol !== 'dinkster' || !registry) return
    const current = () => live && wanted && props.entry.session.doc === snapshot &&
      props.entry.session.doc.items[item.id] === item && activeProjectId() === project &&
      props.app.backends.get().includes(owner) && owner.registry.get() === registry
    void (async () => {
      const asset = await props.app.boards.resolveMediaAsset(props.entry.id, item.id, current)
      if (!asset || !current()) return
      const sources = await boardContinuationSources(props.app, props.entry, project, asset, current)
      if (!current()) return
      setLoaded({ continuation: { itemId: item.id, asset, resolve: registry.resolve }, sources, current })
      if (sources.errors.length) props.onError(sources.errors.join('; '))
    })().catch((reason) => { if (current()) props.onError(String(reason instanceof Error ? reason.message : reason)) })
  })
  createEffect(() => {
    const owner = backend()
    const item = props.item()
    const job = item.asset.origin?.['job']
    const run = job === undefined ? undefined : board().runs?.[job]
    executions(); tick()
    setOpenRef(undefined)
    if (owner?.protocol !== 'dinkster' || !job || !run) return
    const existing = [...props.app.store.executions.get().values()].find((state) =>
      state.ref.connection === owner.id && state.jobRef === job && state.artifact)
    if (existing) { setOpenRef(existing.ref); return }
    let wanted = true
    onCleanup(() => { wanted = false })
    const current = () => live && wanted && props.app.backends.get().includes(owner) &&
      props.entry.session.doc.items[item.id] === item
    void owner.connection.getHistoryRun(job, LIBRARY_SCOPE).then(async (record) => {
      if (!record || !current()) return
      const ref = await props.app.restoreBoardCardRun(props.entry, run.card, record, current)
      if (current()) setOpenRef(ref)
    }).catch(() => { /* An unavailable producing workflow has no action. */ })
  })
  const place = async (selected: CollectionEntry | 'workflow' | 'blueprint') => {
    const request = loaded()
    const owner = backend()
    if (!request || !request.current() || placing || owner?.protocol !== 'dinkster') return
    placing = true
    try {
      const point = props.item().rect
      const id = typeof selected === 'string'
        ? await props.choose(selected, point, { value: request.continuation, current: request.current,
          source: selected === 'workflow' ? request.sources.workflows : request.sources.blueprints })
        : await props.app.boards.placeCard(props.entry.id, {
          project: activeProjectId(), baseUrl: owner.baseUrl, kind: selected.kind as 'workflow' | 'blueprint',
          source: selected.ref as BoardCardSource, name: selected.title,
        }, point, request.current, request.continuation)
      if (live && id && props.entry.session.doc.items[id]) props.select(id)
    } catch (reason) {
      if (live) props.onError(reason instanceof Error ? reason.message : String(reason))
    } finally { placing = false }
  }
  return <ProductBoardResultBar onRemove={props.remove} actionsRef={props.actionsRef}
    differences={differences()}
    onUseValues={differences().length ? () => {
      const run = take()
      if (!run?.values) return
      const outcome = props.entry.session.dispatch({ command: 'board.card.inputs', params: { id: run.card, values: run.values } })
      if (!outcome.ok) props.onError(outcome.diagnostics.map((diagnostic) => diagnostic.message).join('; '))
    } : undefined}
    onOpenWorkflow={openRef() ? () => void props.app.openExecutionView(openRef()!) : undefined}
    continuation={loaded() ? {
      kind: props.item().kind,
      recent: loaded()!.sources.recent.map((entry) => ({ label: entry.title,
        icon: entry.kind === 'blueprint' ? BlueprintIcon : Workflow, onSelect: () => void place(entry) })),
      onChooseWorkflow: () => void place('workflow'),
      onChooseBlueprint: () => void place('blueprint'),
    } : undefined} />
}

function BoardPage(props: { app: AppState; entry: BoardEntry; saveError: string | undefined; clearSaveError: () => void }) {
  const [menu, setMenu] = createSignal<CanvasCornerMenu>()
  const [compare, setCompare] = createSignal<readonly BoardMediaItem[]>()
  const [error, setError] = createSignal<string>()
  const [wheelNavigationMode, setWheelNavigationMode] = createSignal(props.app.settings.get<WheelNavigationMode>('canvas.scrollBehavior'))
  onCleanup(props.app.settings.changed.subscribe(() => setWheelNavigationMode(props.app.settings.get<WheelNavigationMode>('canvas.scrollBehavior'))))
  const resultErrors = useSignal(props.app.boardResultErrors)
  const clearError = () => {
    setError(undefined)
    props.clearSaveError()
    const errors = new Map(props.app.boardResultErrors.get())
    errors.delete(props.entry)
    props.app.boardResultErrors.set(errors)
  }
  const backends = useSignal(props.app.backends)
  const boardBackend = () => backends().find((backend) => backend.baseUrl === props.entry.baseUrl && backend.protocol === 'dinkster')
  const executions = useSignal(props.app.store.executions)
  const submissions = useSignal(props.app.boardCardSubmissions)
  const sectionRuns = useSignal(props.app.boardSectionRuns)
  const changed = useSignal(props.app.boards.changed)
  const pendingRuns = createMemo(() => {
    executions(); changed(); backends()
    return Object.values(props.entry.session.doc.items).flatMap((card) => {
      if (card.kind !== 'workflow' && card.kind !== 'blueprint') return []
      const active = props.app.executionsForBoardCard(props.entry, card.id)
        .filter((run) => run.status === 'queued' || run.status === 'running')
      const preparing = submissions().get(props.app.boardCardKey(props.entry, card.id))
      if (active.length) return active.map((run) => {
        const progress = executionProgress(run)?.value
        return { job: run.jobRef ?? run.key, card: card.id, places: props.app.boardResultPlaces(props.entry, run),
          label: boardCardStatusLabel(!!preparing, run), running: !preparing && run.status === 'running',
          ...(progress === undefined ? {} : { progress }) }
      })
      return preparing?.places ? [{ job: props.app.boardCardKey(props.entry, card.id), card: card.id,
        places: preparing.places, label: boardCardStatusLabel(true), running: false }] : []
    })
  })
  let live = true
  let drop = 0
  const [mediaPicker, setMediaPicker] = createSignal<{
    entry: BoardEntry; backend: Extract<Backend, { protocol: 'dinkster' }>; project: string
    point: { x: number; y: number }
  }>()
  const [placingMedia, setPlacingMedia] = createSignal(false)
  const [mediaError, setMediaError] = createSignal<string>()
  let importAbort: AbortController | undefined
  const [busy, setBusy] = createSignal(false)
  const [picking, setPicking] = createSignal<{
    entry: BoardEntry; backend: Extract<Backend, { protocol: 'dinkster' }>; project: string
    kind: 'workflow' | 'blueprint'
    point: { x: number; y: number }; source: CollectionSource; finish: (id?: string) => void
    continuation?: Continuation
    stillWanted?: () => boolean
  }>()
  const [placing, setPlacing] = createSignal(false)
  const cancelPicker = () => {
    const request = picking()
    setPicking(undefined)
    setPlacing(false)
    request?.finish()
  }
  const chooseCard = (kind: 'workflow' | 'blueprint', point: { x: number; y: number },
    continuation?: { value: Continuation; source: CollectionSource; current: () => boolean },
  ): Promise<string | undefined> => {
    cancelPicker()
    const backend = boardBackend()
    if (!backend || backend.protocol !== 'dinkster') return Promise.resolve(undefined)
    const project = activeProjectId()
    const owner = () => props.app.backends.get().includes(backend) ? backend : undefined
    return new Promise((finish) => setPicking({
      entry: props.entry, backend, project, kind, point: { ...point }, finish,
      source: continuation?.source ?? (kind === 'workflow' ? workflowsSource(props.app, owner, project) : boardBlueprintsSource(owner, project)),
      ...(continuation === undefined ? {} : { continuation: continuation.value, stillWanted: continuation.current }),
    }))
  }
  const pickCard = async (selected: CollectionEntry) => {
    const request = picking()
    if (!request || placing() || selected.owner !== request.backend.id) return
    const owned = () => live && picking() === request && props.entry === request.entry &&
      props.app.activeTabId.get() === `page:board:${request.entry.id}` && activeProjectId() === request.project &&
      props.app.backends.get().includes(request.backend)
    const current = () => owned() && (request.stillWanted?.() ?? true)
    setPlacing(true)
    try {
      const id = await props.app.boards.placeCard(request.entry.id, {
        project: request.project, baseUrl: request.backend.baseUrl, kind: request.kind,
        source: request.kind === 'workflow' ? { kind: 'library', recordId: selected.id } : selected.ref as BoardCardSource,
        name: selected.title,
      }, request.point, current, request.continuation)
      if (!owned()) return
      clearError()
      setPicking(undefined)
      request.finish(id)
    } catch (reason) {
      if (owned()) {
        setError(reason instanceof Error ? reason.message : String(reason))
        cancelPicker()
      }
    } finally {
      if (picking() === request) setPlacing(false)
    }
  }
  const activeTabId = useSignal(props.app.activeTabId)
  createEffect(() => {
    const request = picking()
    if (request && (request.entry !== props.entry || activeTabId() !== `page:board:${request.entry.id}` ||
      !backends().includes(request.backend))) cancelPicker()
  })
  createEffect(() => {
    const request = mediaPicker()
    if (request && (request.entry !== props.entry || activeTabId() !== `page:board:${request.entry.id}` ||
      !backends().includes(request.backend))) setMediaPicker(undefined)
  })
  const openWorkflow = async (recordId: string, exposure: boolean) => {
    const backend = boardBackend()
    if (!backend) return
    if (await props.app.openFromLibrary(recordId, backend.id) && exposure) {
      const tab = props.app.activeTab()
      if (tab) props.app.setLens(tab.id, 'exposure')
    }
  }
  const openBlueprint = async (cardId: string) => {
    try {
      await props.app.openBoardBlueprint(props.entry, cardId)
    } catch (reason) {
      if (live && props.app.activeTabId.get() === `page:board:${props.entry.id}` && props.app.boards.entries.get().includes(props.entry))
        setError(failureMessage(reason, 'The Blueprint could not be opened.'))
    }
  }
  const [destination, setDestination] = createSignal<UploadDestinationChoice>({ remember: false })
  const [destinationAvailable, setDestinationAvailable] = createSignal(false)
  const [importing, setImporting] = createSignal<{
    files: readonly File[]; point: { x: number; y: number }; entry: BoardEntry; backend: Backend; project: string
  }>()
  const cancelImport = () => {
    importAbort?.abort()
    importAbort = undefined
    setImporting(undefined)
    setBusy(false)
  }
  createEffect(() => {
    const entry = props.entry
    const request = importing()
    if (request && (request.entry !== entry || !backends().some((backend) =>
      backend.id === request.backend.id && backend.connection === request.backend.connection))) cancelImport()
  })
  const stageImport = (files: readonly File[], point: { x: number; y: number }) => {
    if (!files.length) return
    ++drop
    cancelImport()
    const backend = props.app.backends.get().find((candidate) => candidate.baseUrl === props.entry.baseUrl)
    if (!backend) { setError('This Board\'s backend is unavailable'); return }
    const unsupported = files.find((file) => !boardMediaKindOf(file.type))
    if (unsupported) { setError(`Unsupported Board media: ${unsupported.name}`); return }
    const project = activeProjectId()
    setDestination(readUploadDestination(String(backend.id), project))
    setImporting({ files: [...files], point: { ...point }, entry: props.entry, backend, project })
  }
  const confirmImport = async () => {
    const request = importing()
    if (!request || busy()) return
    const abort = new AbortController()
    importAbort = abort
    const choice = { ...destination() }
    const current = () => live && !abort.signal.aborted && props.entry === request.entry &&
      activeProjectId() === request.project && props.app.backends.get().some((backend) =>
        backend.id === request.backend.id && backend.connection === request.backend.connection)
    setBusy(true)
    try {
      const files = []
      for (const file of request.files) {
        abort.signal.throwIfAborted()
        files.push(await inspectBoardMedia(file, abort.signal))
        if (!current()) return
      }
      await props.app.boards.importMedia(request.entry.id, files, request.point, {
        ...(choice.mount ? { mount: choice.mount } : {}), ...(choice.folder ? { folder: choice.folder } : {}),
      }, abort.signal)
      if (!current()) return
      try { saveUploadDestination(String(request.backend.id), request.project, choice) } catch { /* Storage failure does not undo an import. */ }
      clearError()
      setImporting(undefined)
    } catch (reason) {
      if (current()) { setError(reason instanceof RequestFailure ? failureMessage(reason, 'Files could not be imported.') : reason instanceof Error ? reason.message : String(reason)); setImporting(undefined) }
    } finally {
      if (importAbort === abort) { importAbort = undefined; setBusy(false) }
    }
  }
  let corner: HTMLDivElement | undefined
  const dismiss = (event: PointerEvent | KeyboardEvent) => {
    if (event instanceof KeyboardEvent ? event.key === 'Escape' : !corner?.contains(event.target as Node))
      setMenu(undefined)
  }
  window.addEventListener('pointerdown', dismiss)
  window.addEventListener('keydown', dismiss)
  onCleanup(() => {
    live = false
    cancelPicker()
    cancelImport()
    window.removeEventListener('pointerdown', dismiss)
    window.removeEventListener('keydown', dismiss)
  })
  return <div class="board-page">
    <Show when={error() ?? resultErrors().get(props.entry) ?? props.saveError}>{(message) => <ProductErrorBanner onDismiss={clearError}>{message()}</ProductErrorBanner>}</Show>
    <div class="board-page-canvas"><ProductBoard
    fill
    store={props.entry.session}
    initialViewport={props.app.boards.viewport(props.entry.id)}
    onViewportChange={(viewport) => props.app.boards.setViewport(props.entry.id, viewport)}
    start={{ hint: t('board.start.message'), or: t('templatesEntry.or'), workflow: t('board.start.addWorkflow') }}
    wheelNavigationMode={wheelNavigationMode()}
    pendingRuns={pendingRuns()}
    sectionRun={(id) => {
      const run = sectionRuns().get(props.app.boardCardKey(props.entry, id))
      const start = (all = false) => {
        clearError()
        void props.app.queueBoardSection(props.entry, id, all).catch((reason) => {
          if (live) setError(reason instanceof Error ? reason.message : String(reason))
        })
      }
      return { progress: run ? `Running ${Math.min(run.index + 1, run.cards.length || 1)} of ${run.cards.length || 1}` : undefined,
        onRun: () => start(), onRunAll: () => start(true),
        onStop: () => { void props.app.stopBoardSection(props.entry, id).catch((reason) => setError(String(reason))) } }
    }}
    onCompare={setCompare}
    result={(item, select, remove, actionsRef) => <BoardResultActions app={props.app} entry={props.entry}
      item={item} select={select} remove={remove} actionsRef={actionsRef} choose={chooseCard} onError={setError} />}
    onAddCard={boardBackend() ? {
      workflow: (point) => chooseCard('workflow', point), blueprint: (point) => chooseCard('blueprint', point),
    } : {}}
    onWireResult={(itemId, cardId, inputKey) => {
      const backend = boardBackend()
      const registry = backend?.registry.get()
      const entry = props.entry
      const project = activeProjectId()
      if (!backend || !registry) return
      const current = () => live && props.entry === entry && activeProjectId() === project &&
        props.app.backends.get().includes(backend) && backend.registry.get() === registry
      void props.app.boards.wireResult(entry.id, itemId, cardId, inputKey, registry.resolve, current)
        .catch((reason) => { if (current()) setError(reason instanceof Error ? reason.message : String(reason)) })
    }}
    card={(card, remove, inputPosition, draggedResult) => <BoardCard app={props.app} entry={props.entry} card={card()}
      draggedResult={draggedResult()}
      onInputPosition={inputPosition}
      onOpen={card().source.kind === 'library'
        ? () => { const source = card().source; if (source.kind === 'library') void openWorkflow(source.recordId, false) }
        : () => { void openBlueprint(card().id) }}
      onChooseInputs={card().source.kind === 'library' ? () => { const source = card().source; if (source.kind === 'library') void openWorkflow(source.recordId, true) } : undefined}
      onRemove={remove} />}
    onAddMedia={(point) => {
      const backend = boardBackend()
      if (!backend) { setError('This Board\'s backend is unavailable'); return }
      setMediaError(undefined)
      setPlacingMedia(false)
      setMediaPicker({ entry: props.entry, backend, project: activeProjectId(), point: { ...point } })
    }}
    onDropMedia={(event, point) => {
      if (event.dataTransfer?.files.length) { stageImport([...event.dataTransfer.files], point); return }
      const cardText = event.dataTransfer?.getData(LIBRARY_CARD_DRAG_TYPE)
      if (cardText) {
        const backend = boardBackend()
        if (!backend) return
        const entry = props.entry
        const project = activeProjectId()
        const current = () => live && props.entry === entry && activeProjectId() === project &&
          props.app.activeTabId.get() === `page:board:${entry.id}` && props.app.backends.get().includes(backend)
        void (async () => {
          try {
            const data = readLibraryCardDrag(cardText)
            if (data.project !== project || data.owner !== backend.id) return
            await props.app.boards.placeCard(entry.id, { project, baseUrl: backend.baseUrl, kind: data.kind,
              source: { kind: 'library', recordId: data.recordId }, name: data.name }, point, current)
            if (current()) clearError()
          } catch (reason) {
            if (current()) setError(reason instanceof Error ? reason.message : String(reason))
          }
        })()
        return
      }
      const text = event.dataTransfer?.getData(ASSET_DRAG_TYPE)
      if (!text) return
      const entry = props.entry
      const request = ++drop
      void (async () => {
        try {
          const { project, baseUrl, asset } = readAssetDrag(text)
          await props.app.boards.placeMedia(entry.id, { project, baseUrl, assets: [{
            digest: asset.digest, mediaType: asset.mediaType, name: asset.name.slice(0, BOARD_MAX_NAME),
          }] }, point)
          if (live && props.entry === entry && request === drop) clearError()
        } catch (reason) {
          if (live && props.entry === entry && request === drop)
            setError(reason instanceof RequestFailure ? failureMessage(reason, 'The file could not be placed.') : reason instanceof Error ? reason.message : String(reason))
        }
      })()
    }}
    assetUrl={(asset) => `${props.entry.baseUrl}/api/assets/${encodeURIComponent(asset.digest)}`}
    viewControls={(view) => <BoardViewControls app={props.app} view={view}
      ref={(element) => { corner = element }}
      menu={menu()} onMenu={setMenu}
    />}
  /></div>
    <Show when={compare()}>{(items) => <ExecutedImageViewer
      images={items().map((item) => ({ key: item.id, runtimeId: item.asset.origin?.['node'] ?? item.id,
        outputId: 'picture', descriptorIndex: 0, kind: 'asset' as const,
        url: `${props.entry.baseUrl}/api/assets/${encodeURIComponent(item.asset.digest)}`,
        mediaType: item.asset.mediaType, name: item.asset.name, digest: item.asset.digest,
      }))}
      initialIndex={0} initialMode="side-by-side"
      provenance={{ backendId: boardBackend()?.id ?? '', backendLabel: boardBackend()?.label ?? 'Board',
        backendAvailable: !!boardBackend(), showBackend: false, workflowName: props.entry.title,
        nodeTitle: () => 'Board',
      }}
      backendUrl={props.entry.baseUrl} tabs={props.app.pages} onRequestClose={() => setCompare(undefined)}
    />}</Show>
    <Show when={mediaPicker()} keyed>{(request) => {
      const authority = request.backend.scopedClient.remoteChoiceAuthority()
      const current = () => live && mediaPicker() === request && props.entry === request.entry &&
        props.app.activeTabId.get() === `page:board:${request.entry.id}` && activeProjectId() === request.project &&
        props.app.backends.get().includes(request.backend) && request.backend.scopedClient.remoteChoiceAuthority() === authority
      return <AssetPicker title={t('board.addMedia.title')}
        state={{ label: 'Media', initial: [], declaredType: { kind: 'list', element: { kind: 'concrete', name: 'ASSET' } },
          spec: { widgetType: 'ASSET', allowUpload: true, options: { accept: ['image/*', 'video/*', 'audio/*'] } } }}
        backend={() => request.backend} current={current} unchanged={current}
        {...(request.backend.registry.get()?.uploadLimits === undefined ? {} : { uploadLimits: request.backend.registry.get()!.uploadLimits! })}
        close={() => setMediaPicker(undefined)} commitPending={placingMedia} commitError={mediaError}
        commitValue={async (value) => {
          if (placingMedia() || !current() || !Array.isArray(value) || !value.length ||
            !value.every((asset) => isAssetRefValue(asset) && boardMediaKindOf(asset.mediaType))) return false
          setPlacingMedia(true)
          try {
            await props.app.boards.placeMedia(request.entry.id, {
              project: request.project, baseUrl: request.backend.baseUrl,
              assets: value.filter(isAssetRefValue).map((asset) => ({ digest: asset.digest,
                mediaType: asset.mediaType, name: asset.name.slice(0, BOARD_MAX_NAME) })),
            }, request.point)
            if (current()) { clearError(); setMediaPicker(undefined) }
            return true
          } catch (reason) {
            if (current()) setMediaError(failureMessage(reason, 'The media could not be placed.'))
            return false
          } finally { if (mediaPicker() === request) setPlacingMedia(false) }
        }} />
    }}</Show>
    <Show when={picking()} keyed>{(request) => <ModalSurface title={t(request.kind === 'workflow' ? 'board.chooseWorkflow' : 'board.chooseBlueprint')}
      modalId="board-card-picker" testId="board-card-picker" onRequestClose={cancelPicker}>
      <div class="library-panel">
      <CollectionPanel sources={[request.source]} variant="select" defaultMode="list" searchPriority="primary" keepControlsOnError
        {...(request.kind === 'blueprint' ? { errorMessage: t('board.savedBlueprintsFailed') } : {})}
        renderState={(state) => state.kind === 'empty' ? <ProductEmptyState
          title={t(request.kind === 'workflow' ? 'board.noWorkflows' : 'board.noBlueprints')} /> : undefined}
        detailRail={(entry) => <Show when={entry}>{(selected) => <><aside class="library-detail-rail" data-selected="true">
          <strong>{selected().title}</strong>
          <Show when={selected().description}>{(description) => <p>{description()}</p>}</Show>
          <ProductActionFooter>
            <ProductButton icon={request.kind === 'workflow' ? Workflow : BlueprintIcon} variant="primary" loading={placing()} onClick={() => void pickCard(selected())}>
              {t(request.kind === 'workflow' ? 'board.addWorkflow' : 'board.addBlueprint')}
            </ProductButton>
          </ProductActionFooter>
        </aside><ProductScrollbar /></>}</Show>}
        pick={{ confirm: true, pickable: (entry) => entry.owner === request.backend.id,
          onPick: (entry) => void pickCard(entry) }} onEscape={cancelPicker} />
      </div>
    </ModalSurface>}</Show>
    <Show when={importing()} keyed>{(request) => <ModalSurface
      title={t('board.import.title')} modalId="canvas-import" testId="board-import-dialog" focusArrives
      onRequestClose={cancelImport} closeLabel={t('canvasImport.cancel')}>
      <div class="canvas-import-choice">
        <p>{t('canvasImport.description', { name: request.files.map((file) => file.name).join(', ') })}</p>
        <UploadDestination connection={request.backend.connection} machine={request.backend.label} multipleMachines={backends().length > 1}
          value={destination()} disabled={busy()} onChange={setDestination} onAvailabilityChange={setDestinationAvailable} />
        <ProductActionFooter>
          <ProductButton icon={X} type="button" onClick={cancelImport}>{t('canvasImport.cancel')}</ProductButton>
          <ProductButton icon={Images} labels={[t('board.import.busy'), t('board.import.confirm')]} type="button" variant="primary" data-testid="board-import-confirm" ref={focusOnArrival} disabled={!destinationAvailable() || busy()} loading={busy()}
            onClick={() => void confirmImport()}>{t(busy() ? 'board.import.busy' : 'board.import.confirm')}</ProductButton>
        </ProductActionFooter>
      </div>
      <ProductScrollbar />
    </ModalSurface>}</Show>
  </div>
}

/** Register each Board identity once, over the same page host as other documents. */
export function installBoardPages(app: AppState): () => void {
  const registrations = new Map<string, () => void>()
  const [changed, setChanged] = createSignal(0)
  const unsubscribeChanged = app.boards.changed.subscribe((value) => setChanged(value))
  let open = new Set<string>()
  const pageId = (id: string) => `board:${id}`
  const enabled = () => app.settings.get<boolean>('features.board.enabled')
  const syncEntries = () => {
    const entries = app.boards.entries.get()
    for (const [id, unregister] of registrations) {
      if (entries.some((entry) => entry.id === id)) continue
      registrations.delete(id)
      unregister()
    }
    for (const entry of entries) {
      if (registrations.has(entry.id)) continue
      const [saveError, setSaveError] = createSignal<string>()
      registrations.set(entry.id, app.pages.register({
        id: pageId(entry.id),
        get title() { changed(); return app.boards.entries.get().find((candidate) => candidate.id === entry.id)?.title ?? t('board.title') },
        icon: Images, enabled,
        dirty: () => { changed(); return app.boards.isDirty(entry.id) },
        save: async () => {
          const owner = app.boards.entries.get().find((candidate) => candidate.id === entry.id)
          if (!owner) return
          try {
            await app.boards.save(entry.id)
            if (app.boards.entries.get().includes(owner)) setSaveError(undefined)
          } catch (reason) {
            if (!app.boards.entries.get().includes(owner)) return
            if (failureReason(reason) === DUPLICATE_BOARD_NAME || reason instanceof Error && reason.message === DUPLICATE_BOARD_NAME) {
              app.documentNameProblems.update((problems) => new Map(problems).set(`page:board:${entry.id}`, DUPLICATE_BOARD_NAME))
              return
            }
            setSaveError(reason instanceof RequestFailure ? failureMessage(reason, 'The board could not be saved.') : reason instanceof Error ? reason.message : String(reason))
          }
        },
        snapshot: () => app.boards.entries.get().find((candidate) => candidate.id === entry.id)?.session.doc,
        component: () => {
          const entries = useSignal(app.boards.entries)
          return <Show when={entries().find((candidate) => candidate.id === entry.id)}>
            {(current) => <BoardPage app={app} entry={current()} saveError={saveError()} clearSaveError={() => setSaveError(undefined)} />}
          </Show>
        },
      }))
    }
  }
  const unsubscribeEntries = app.boards.entries.subscribe(syncEntries)
  const unsubscribeTabs = app.pages.changed.subscribe((tabs) => {
    const next = new Set(tabs.map((tab) => tab.id))
    const closed = [...open].filter((id) => !next.has(`page:${pageId(id)}`))
    open = new Set([...registrations.keys()].filter((id) => next.has(`page:${pageId(id)}`)))
    for (const id of closed) app.boards.close(id)
  })
  let unregisterCommand: (() => void) | undefined
  const syncSetting = () => {
    if (enabled()) {
      if (unregisterCommand) return
      unregisterCommand = app.frontendDoors.command('board.new', {
        get label() { return t('command.board.new') },
        enabled: () => app.collabBackend() !== undefined,
        run: async () => {
          const backend = app.collabBackend()
          if (!enabled() || !backend) return
          const entry = await app.boards.create(backend.baseUrl)
          app.pages.open(pageId(entry.id))
        },
      })
    } else {
      unregisterCommand?.()
      unregisterCommand = undefined
    }
  }
  const unsubscribeSettings = app.settings.changed.subscribe(syncSetting)
  syncEntries()
  syncSetting()
  return () => {
    unsubscribeSettings()
    unsubscribeTabs()
    unsubscribeEntries()
    unsubscribeChanged()
    unregisterCommand?.()
    for (const unregister of registrations.values()) unregister()
    registrations.clear()
  }
}
