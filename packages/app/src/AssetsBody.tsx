import Images from 'lucide-solid/icons/images'
import Upload from 'lucide-solid/icons/upload'
import { uploadAdmission } from '@dinkster/client'
import { importAssetFile } from './asset-browser/import-file.js'
import { mediaKindForAccept } from './asset-browser/helpers.js'
import { classifyDroppedFile, pickerAccept, transportCandidate } from './file-drop.js'
import type { PanelDescriptor } from './panels.js'
import { createEffect, createMemo, createSignal, For, onCleanup, Show, untrack } from 'solid-js'
import type { DinksterConnection, ModelDownloadJob, MountSettings } from '@dinkster/client'
import { formatNumber, type CollectionEntry, type CollectionSource, type MessageParams, type ReadonlySignal } from '@dinkster/core'
import { createPageLoad, type PageLoadError, ProductButton as ProductFilledButton, ProductLoading, ProductNotice, ProductPanelMessage, ProductProgress } from '@dinkster/ui'
import Folder from 'lucide-solid/icons/folder'
import FolderOpen from 'lucide-solid/icons/folder-open'
import Info from 'lucide-solid/icons/info'
import LayoutGrid from 'lucide-solid/icons/layout-grid'
import Funnel from 'lucide-solid/icons/funnel'
import type { LucideIcon } from 'lucide-solid'
import { CollectionPanel, type CollectionPanelState } from './CollectionPanel.js'
import { assetCollectionSource, assetItemOf } from './asset-browser/collection-adapter.js'
import { useAsset } from './asset-view.js'
import { mountAssetSource } from './asset-browser/mountAssetSource.js'
import { ASSET_FAMILY_ICONS, AssetCard, AssetRow } from './asset-browser/asset-tiles.js'
import { AssetFolderRows, AssetOptionsMenu, AssetPlaceMenu, AssetViewSwitch, assetPlaceLabel, assetSort, setAssetSort } from './asset-browser/control-bar.js'
import { AssetEntrySelection, AssetSelectionArea } from './asset-browser/rail.js'
import { AssetModels } from './asset-browser/asset-models.js'
import { createAssetTrash } from './asset-browser/trash.js'
import { assetViewerKey, createAssetMediaActions } from './asset-browser/media-actions.js'
import { PlayerMenu } from './PreviewMenu.js'
import type { AppState } from './app-state.js'
import { Icon } from './Icon.js'
import { ProductButton, ProductFileInput } from './ProductControls.js'
import { useAppMessage } from './locale.js'
import type { FileFacts } from './file-facts.js'
import { ProductEmptyState } from './ProductSurfaces.js'
import { failureMessage, pageLoadFailure } from './request-failure.js'
import { activeProjectId } from './projects.js'
import { useSignal } from './solid-adapter.js'
import { dataChanged, dataRead, invalidateMountsStore, watchData } from './data-invalidation.js'
import { libraryAuthority, engineMountSettingsRead } from './engine-reads.js'
import { draggableMediaAsset, endAssetDrag, startAssetDrag, type AssetDrag } from './asset-browser/drag.js'
import { ProductPanelNavigation, ProductRetryButton } from '@dinkster/ui'
import Search from 'lucide-solid/icons/search'

type AssetMessage = (key: string, params?: MessageParams) => string

interface AssetKindChoice {
  readonly id: string
  readonly icon: LucideIcon
  /** The kind sent with every page; absent for All, and for Models, which lists the model folders instead. */
  readonly kind?: string
}

/** The row of kinds. Masks are images. Latent joins only once the engine holds one. */
const KINDS: readonly AssetKindChoice[] = [
  { id: 'all', icon: LayoutGrid },
  { id: 'non-models', icon: Funnel },
  { id: 'images', icon: ASSET_FAMILY_ICONS.image, kind: 'media/image' },
  { id: 'video', icon: ASSET_FAMILY_ICONS.video, kind: 'media/video' },
  { id: 'audio', icon: ASSET_FAMILY_ICONS.audio, kind: 'media/audio' },
  { id: '3d', icon: ASSET_FAMILY_ICONS.model3d, kind: 'media/model3d' },
  { id: 'text', icon: ASSET_FAMILY_ICONS.text, kind: 'document/text' },
  { id: 'models', icon: ASSET_FAMILY_ICONS.model },
  { id: 'latent', icon: ASSET_FAMILY_ICONS.latent, kind: 'data/latent' },
]

const VIEW_KEY = 'dinkster.assetsPanel.view.v1:all'

function assetState(state: CollectionPanelState, message: AssetMessage, widen?: () => void, widerLabel?: string) {
  if (state.kind === 'loading') return <ProductLoading label={message('assets.state.loading.title')} />
  if (state.kind === 'error') return <ProductNotice tone="error">{message('assets.state.error.title')}{state.message ? `: ${state.message}` : ''}</ProductNotice>
  if (state.kind === 'no-match') {
    const action = widen && widerLabel ? <ProductFilledButton density="panel" icon={Search} onClick={widen}>{widerLabel}</ProductFilledButton> : undefined
    return <ProductEmptyState title={message('assets.state.noMatch.title')} action={action} />
  }
  return <ProductEmptyState title={message('assets.state.empty.title')} />
}

export function AssetsBody(props: {
  readonly app?: AppState
  readonly connection: DinksterConnection; readonly backendId: string; readonly baseUrl?: string; readonly backendLabel?: string
  readonly fileFacts?: FileFacts | undefined
  readonly onOpenStorage?: () => void; readonly mountFocus?: { readonly mountId: string } | undefined
  readonly assetFocus?: { readonly digest: string; readonly name: string } | undefined
  /** Opens the kind Models at one model folder. */
  readonly modelsFocus?: { readonly modelLocationId: string } | undefined
  readonly onAddModelFolder?: () => void
  readonly modelDownloads?: ReadonlySignal<readonly ModelDownloadJob[]>
  readonly onModelDownload?: (job: ModelDownloadJob) => void
  readonly initialKindId?: string | undefined
  readonly onKindChange?: (id: string) => void
  readonly onImported?: (name: string) => void
}) {
  const message = useAppMessage()
  const project = activeProjectId()
  onCleanup(endAssetDrag)
  const discovery = createPageLoad<MountSettings>()
  const mounts = createMemo(() => discovery.value()?.mounts.filter((mount) => !mount.kind?.startsWith('model/')
    && (mount.state === 'ready' || mount.state === 'scanning')) ?? [])
  const loading = () => discovery.value() === undefined && discovery.pending()
  const discoveryError = () => discovery.error() as PageLoadError | undefined
  const [retryTick, setRetryTick] = createSignal(0)
  const [refreshTick, setRefreshTick] = createSignal(0)
  const outputUnconfigured = () => discovery.value() !== undefined && discovery.value()?.outputMount === undefined
  const [recursive, setRecursive] = createSignal(true)
  const [kindId, setKindId] = createSignal(props.initialKindId ?? 'all')
  const uploadLimits = useSignal(props.connection.uploadLimits)
  const status = useSignal(props.connection.status)
  const authority = createPageLoad<readonly string[]>()
  const allowed = (key: string) => authority.value()?.includes(key) === true && !authority.pending()
  const canTrash = createMemo(() => status() === 'connected' && allowed('assets:read') &&
    ['assets:delete', 'assets:restore', 'assets:purge', 'settings:write'].some(allowed))
  const trash = createAssetTrash(props.connection, project, props.app, canTrash, () => setRefreshTick(tick => tick + 1),
    (digest, location) => {
      const tab = props.app?.pages.opened(`viewer:${assetViewerKey(props, project, digest, location)}`)
      if (tab) props.app?.pages.close(tab.id)
    })
  const media = createAssetMediaActions(props, project, trash)
  const [uploading, setUploading] = createSignal(false)
  const [uploadError, setUploadError] = createSignal<string>()
  const [importedFocus, setImportedFocus] = createSignal<{ digest: string; name: string }>()
  const focus = () => importedFocus() ?? props.assetFocus
  const uploads = () => allowed('assets:write') && uploadAdmission(uploadLimits(), undefined).uploads
  const principal = useSignal(props.connection.principalGeneration)
  let uploadAbort: AbortController | undefined
  onCleanup(() => uploadAbort?.abort())
  createEffect(() => {
    principal()
    status()
    const read = libraryAuthority({ connection: props.connection })
    const load = () => { void authority.load(read, { retainValue: false }) }
    load()
    onCleanup(watchData(read, load))
    onCleanup(() => uploadAbort?.abort())
  })
  createEffect(() => { props.assetFocus; setImportedFocus(undefined) })
  const upload = async (file: File, destination: { mount?: string; folder?: string }) => {
    if (uploading() || !uploads() || status() !== 'connected') return
    const abort = new AbortController()
    uploadAbort = abort
    const current = () => !abort.signal.aborted && activeProjectId() === project
    setUploading(true)
    setUploadError(undefined)
    try {
      let mediaType = transportCandidate(file) ? '' : file.type
      let kind = mediaKindForAccept([mediaType])
      if (!kind) {
        const classified = await classifyDroppedFile(file)
        if (!current()) return
        if (classified.kind === 'image' || classified.kind === 'audio' || classified.kind === 'video') {
          mediaType = classified.mediaType
          kind = `media/${classified.kind}`
        }
      }
      if (!kind) { setUploadError(message('assets.upload.mediaOnly')); return }
      const result = await importAssetFile(file, {
        baseUrl: props.baseUrl ?? '', connection: props.connection,
        accept: ['image/*', 'audio/*', 'video/*'], kind, mediaType, destination, current, signal: abort.signal,
      })
      if (!result || !current()) return
      dataChanged(props.connection, 'mount-entries', 'asset-selections', 'asset-folders')
      setKindId('all')
      setRecursive(true)
      setImportedFocus({ digest: result.asset.digest, name: result.asset.name ?? file.name })
      setRefreshTick((tick) => tick + 1)
      props.onImported?.(result.asset.name ?? file.name)
    } catch (error) {
      if (current()) setUploadError(failureMessage(error))
    } finally {
      if (uploadAbort === abort) { uploadAbort = undefined; setUploading(false) }
    }
  }
  createEffect(() => props.onKindChange?.(kindId()))
  const [widenSearch, setWidenSearch] = createSignal<(() => void)>()
  const [widerLabel, setWiderLabel] = createSignal<string>()
  let finishDiscovery!: () => void
  let discoveryGate = new Promise<void>((resolve) => { finishDiscovery = resolve })
  const resetDiscoveryGate = () => {
    discoveryGate = new Promise<void>((resolve) => { finishDiscovery = resolve })
  }

  createEffect(() => {
    retryTick()
    const connection = props.connection
    const principal = useSignal(connection.principalGeneration)()
    let active = true
    let timer: ReturnType<typeof setTimeout> | undefined
    let generation = 0
    let scanning = false
    resetDiscoveryGate()
    const discover = async (): Promise<void> => {
      const request = ++generation
      if (timer !== undefined) clearTimeout(timer)
      try {
        const hadMounts = untrack(() => discovery.value()) !== undefined
        const baseSettings = engineMountSettingsRead(connection)
        await discovery.load(dataRead(connection, 'asset-folders', [principal], async () => {
          try { return await baseSettings() }
          catch (reason) {
            throw pageLoadFailure(
              reason,
              message(hadMounts ? 'assets.folders.refreshFailed' : 'panel.assetsLoadFailed'),
              message('request.access.assets'),
            )
          }
        }, {
          live: false,
          shared: (answer) => {
            scanning = answer.mounts.some((mount) => !mount.kind?.startsWith('model/')
              && (mount.state === 'pending' || mount.state === 'scanning'))
            return !scanning
          },
        }))
        if (!active || request !== generation) return
        if (scanning) {
          timer = setTimeout(() => { invalidateMountsStore(connection, { progressOnly: true }) }, 1000)
        }
      } finally {
        if (active && request === generation && !discovery.pending() && discovery.value() !== undefined) finishDiscovery()
      }
    }
    const unsubscribe = connection.onEvent((event) => {
      if (event.kind === 'nodeOutput' || event.kind === 'completed') setRefreshTick((tick) => tick + 1)
    })
    const watchedMounts = engineMountSettingsRead(connection)
    const unsubscribeMounts = watchData(watchedMounts, () => { void discover() })
    void discover()
    onCleanup(() => {
      active = false
      finishDiscovery()
      unsubscribe(); unsubscribeMounts()
      if (timer !== undefined) clearTimeout(timer)
    })
  })

  const kinds = createMemo(() => KINDS.filter((choice) => choice.id !== 'latent'
    || mounts().some((mount) => mount.kinds?.includes('data/latent') === true)))
  const kind = () => kinds().find((choice) => choice.id === kindId()) ?? KINDS[0]!
  const searchLabel = () => kindId() === 'all' ? message('assets.search') : message('assets.search.kind', { kind: message(`assets.kind.${kindId()}`).toLocaleLowerCase() })
  createEffect(() => { if (!kinds().some((choice) => choice.id === kindId())) setKindId('all') })
  createEffect(() => { if (props.modelsFocus !== undefined) setKindId('models') })
  createEffect(() => { if (props.assetFocus) { setKindId('all'); setRecursive(true) } })
  const placeLabel = (id: string) => assetPlaceLabel(id, message, mounts().find((mount) => mount.id === id)?.name)
  const assetAccess = (digest: string) => useAsset(props.connection, digest)

  // Scan progress changes the status display, not the collection's source.
  const places = createMemo(() => mounts().map((mount) => ({ id: mount.id, label: placeLabel(mount.id) })), undefined, {
    equals: (before, after) => before.length === after.length
      && before.every((place, index) => place.id === after[index]!.id && place.label === after[index]!.label),
  })
  const adapters = createMemo(() => {
    const names = Object.fromEntries(places().map((place) => [place.id, place.label]))
    return [
      ...(places().length === 1 ? [] : [mountAssetSource(props.connection, places().map((place) => place.id), { folders: true, names, excludeModels: kindId() === 'non-models' })]),
      ...places().map((place) => mountAssetSource(props.connection, place.id, { folders: true, names, excludeModels: kindId() === 'non-models' })),
    ]
  })
  const [trashKind, setTrashKind] = createSignal('all')
  const KindRow = (p: { deleted?: boolean }) => <div class="asset-kinds" role="radiogroup" aria-label={message('assets.kind.label')}>
    <For each={p.deleted ? KINDS.filter(k => ['all', 'images', 'video', 'audio', 'text'].includes(k.id)) : kinds()}>{(choice) => <ProductButton class="asset-kind" variant="ghost" size="compact" role="radio"
      aria-checked={choice.id === (p.deleted ? trashKind() : kindId())} aria-label={message(`assets.kind.${choice.id}`)}
      data-tooltip-label={message(`assets.kind.${choice.id}`)}
      data-testid="asset-kind" data-kind={choice.id} icon={choice.icon} onClick={() => p.deleted ? setTrashKind(choice.id) : setKindId(choice.id)} />}</For>
  </div>

  const sources = createMemo((): readonly CollectionSource[] => {
    const owner = props.baseUrl ?? ''
    return adapters().map((adapter) => {
      const source = assetCollectionSource(adapter)
      return {
        ...source,
        get ready() { return discoveryGate },
        page: async (request) => {
          if (discoveryError() && mounts().length === 0) return { items: [], owner }
          return { ...await source.page(request), owner }
        },
        label: adapter.id === 'all-mounts' ? message('assets.place.all') : adapter.label,
        filters: [],
      }
    })
  })

  const DiscoveryStatus = () => <>
    <Show when={discoveryError()} keyed>{(failure) =>
      <ProductPanelMessage testId="assets-error" tone="error" message={failure.message} action={failure.retryable
        ? <ProductRetryButton pending={discovery.pending()} data-testid="assets-retry" onClick={() => { setRetryTick((tick) => tick + 1) }} /> : undefined} />
    }</Show>
    <For each={mounts().filter((mount) => mount.state === 'scanning')}>{(mount) => {
      const label = mount.scanProgress
        ? message('assets.place.scanning', { place: placeLabel(mount.id), done: mount.scanProgress.filesDone, total: mount.scanProgress.filesTotal })
        : message('assets.place.reading', { place: placeLabel(mount.id) })
      return <div class="asset-scan-progress" data-testid="assets-reading-folder" role="status">
        <span>{label}</span>
        <ProductProgress label={label} value={mount.scanProgress && mount.scanProgress.filesTotal > 0
          ? mount.scanProgress.filesDone / mount.scanProgress.filesTotal : undefined} />
      </div>
    }}</For>
  </>

  type BrowserProps = Parameters<typeof CollectionPanel>[0] & { deletedSource?: ReturnType<typeof mountAssetSource> }
  const Browser = (p: BrowserProps) => <CollectionPanel {...p} pageSize={60} pagination="scroll" virtualize
    sort={assetSort()} hostFolders hideCount keepControlsOnError contextMenu={media.contextMenu}
    modeKey={VIEW_KEY} defaultMode="grid" searchPriority="primary" errorMessage={message('panel.assetsLoadFailed')}
    entryContent={(entry, selected, scope) => <Show when={scope.mode() === 'grid'}
      fallback={<AssetRow entry={entry()} assetAccess={assetAccess} />}>
      <AssetCard entry={entry()} assetAccess={assetAccess} picked={selected() ? true : undefined} />
    </Show>}
    detailRail={(entry) => <Show when={entry() !== undefined}><PlayerMenu.Provider value={media.menu}><AssetSelectionArea>
      <AssetEntrySelection entry={entry()} adapters={p.deletedSource ? [p.deletedSource] : adapters()} headingActions={
        <Show when={!p.deletedSource && trash.enabled() && assetItemOf(entry())} keyed fallback={<media.Heading entry={entry()!} />}>{item =>
          <trash.Selection item={item}>{items => <media.Heading entry={entry()!} destructive={items} />}</trash.Selection>
        }</Show>}
        backendId={props.backendId} connection={props.connection} fileFacts={props.fileFacts} backendUrl={props.baseUrl ?? ''} backendLabel={props.backendLabel} />
    </AssetSelectionArea></PlayerMenu.Provider>
    </Show>}
  />
  const Deleted = () => <trash.ListingView browse={(adapter, revision) => {
    const source = assetCollectionSource(adapter)
    const owned: CollectionSource = { ...source, page: async request => ({ ...await source.page(request), owner: props.baseUrl ?? '' }) }
    return <Browser deletedSource={adapter} sources={[owned]} refreshTick={revision} searchLabel={message('assets.search')} searchPlaceholder={message('assets.search')}
      hostFilters={{ kind: KINDS.find(k => k.id === trashKind())?.kind ?? '' }}
      toolbarActions={() => <AssetOptionsMenu sort={assetSort()} onSort={setAssetSort} />}
      navigation={({ mode, setMode }) => <div class="asset-control-row"><KindRow deleted /><AssetViewSwitch mode={mode()} onMode={setMode} /></div>}
      renderState={state => assetState(state, message)} />
  }} />
  return <div class="assets-panel" data-testid="assets-overlay" onDragEnd={endAssetDrag} onKeyDown={trash.onKeyDown}>
    <trash.Feedback />
    <media.Surfaces />
    <ProductPanelNavigation forward={trash.open()} detail={Deleted}>
    <Show when={kindId() !== 'models'} fallback={<AssetModels connection={props.connection} kinds={<KindRow />} onOpenStorage={props.onOpenStorage}
      onAddModelFolder={props.onAddModelFolder} downloadJobs={props.modelDownloads} onDownload={props.onModelDownload} focus={props.modelsFocus} />}>
      <Browser sources={sources()} recursive={recursive()}
        reveal={focus() && { query: focus()!.name, matches: (entry) => assetItemOf(entry)?.digest === focus()?.digest }}
        afterItems={DiscoveryStatus} hostFilters={kind().kind === undefined ? {} : { kind: kind().kind! }}
        drag={{
          enabled: (entry, owner) => owner === (props.baseUrl ?? '') && activeProjectId() === project && draggableMediaAsset(entry) !== undefined,
          start: (entry, event, owner) => {
            const asset = draggableMediaAsset(entry)
            if (!asset || !event.dataTransfer || owner !== (props.baseUrl ?? '') || activeProjectId() !== project) { event.preventDefault(); return }
            const data: AssetDrag = { project, baseUrl: owner, asset }
            startAssetDrag(event.dataTransfer, data, media.forEntry(entry, owner)?.tab)
          },
        }}
        refreshTick={refreshTick}
        searchLabel={searchLabel()} searchPlaceholder={searchLabel()}
        toolbarActions={(sourceId) => <><AssetOptionsMenu sort={assetSort()} onSort={setAssetSort}
          subfolders={sourceId === 'all-mounts' ? undefined : recursive()} onSubfolders={setRecursive} /><trash.Open /></>}
        navigation={({ selectedId, select, folder, folders, navigate, mode, setMode }) => {
          let input: HTMLInputElement | undefined
          const readOnly = () => mounts().find((mount) => `mount:${mount.id}` === selectedId())?.mode === 'read'
          let appliedFocus: { readonly mountId: string } | undefined
          createEffect(() => {
            const request = props.mountFocus
            if (!request || request === appliedFocus || !sources().some((source) => source.id === `mount:${request.mountId}`)) return
            appliedFocus = request
            untrack(() => select(`mount:${request.mountId}`))
          })
          createEffect(() => {
            setWidenSearch(() => selectedId() === 'all-mounts' || recursive() && mounts().length === 1 ? undefined : !recursive()
              ? () => setRecursive(true) : () => { setRecursive(true); select('all-mounts') })
            setWiderLabel(selectedId() === 'all-mounts' ? undefined : message(!recursive() ? 'assets.search.subfolders' : 'assets.search.allMounts'))
          })
          const openFolder = (entry: CollectionEntry) => {
            const path = entry.folder?.path ?? ''
            if (selectedId() !== 'all-mounts') { navigate(path); return }
            const slash = path.indexOf('/')
            select(`mount:${slash < 0 ? path : path.slice(0, slash)}`, slash < 0 ? '' : path.slice(slash + 1))
          }
          // A chosen kind hides the folders that hold none of it.
          const shownFolders = () => kind().kind === undefined && kindId() !== 'non-models' ? folders()
            : folders().filter((entry) => entry.folder?.count !== 0)
          return <>
            <KindRow />
            <div class="asset-control-row">
              <AssetPlaceMenu places={sources().map((source) => ({ id: source.id, label: source.id === 'all-mounts' && kindId() !== 'all'
                ? kindId() === 'non-models' ? message('assets.kind.non-models')
                  : message('assets.place.allKind', { kind: message(`assets.kind.${kindId()}`).toLocaleLowerCase() }) : source.label }))} allId="all-mounts"
                selectedId={selectedId()} folder={folder()} onFolder={navigate} onStorage={props.onOpenStorage}
                onSelect={(id) => { if (id === selectedId()) navigate(''); else { setRecursive(true); select(id) } }} />
              <ProductButton icon={Upload} size="compact" data-testid="assets-upload" disabled={uploading() || !uploads() || readOnly() || status() !== 'connected'}
                data-tooltip-label={authority.pending() ? message('assets.upload.checking') : authority.error() ? message('assets.upload.unavailable')
                  : !allowed('assets:write') ? message('request.reason.access') : status() !== 'connected' ? message('request.reason.unanswered')
                  : !uploads() ? message('assets.import.uploadsUnavailable') : readOnly() ? message('storagePanel.readOnly') : message('assets.upload.mediaOnly')}
                onClick={() => input?.click()}>{message(uploading() ? 'assets.upload.busy' : 'assets.upload.action')}</ProductButton>
              <ProductFileInput ref={(element) => { input = element }} accept={pickerAccept(['image/*', 'audio/*', 'video/*'])}
                disabled={uploading() || !uploads() || readOnly() || status() !== 'connected'}
                onChange={(event) => {
                  const file = event.currentTarget.files?.[0]
                  event.currentTarget.value = ''
                  const id = selectedId()
                  if (file && !readOnly()) void upload(file, id.startsWith('mount:') ? { mount: id.slice(6), ...(folder() ? { folder: folder() } : {}) } : {})
                }} />
              <AssetViewSwitch mode={mode()} onMode={setMode} />
            </div>
            <Show when={uploadError()}>{(error) => <ProductNotice tone="error" onDismiss={() => setUploadError(undefined)}>{error()}</ProductNotice>}</Show>
            <Show when={outputUnconfigured()}>
              <div class="asset-notice" data-testid="assets-output-unconfigured" role="status">
                <Icon icon={Info} />
                <span class="asset-notice-text">{message('assets.notice.noOutput')}</span>
                <Show when={props.onOpenStorage}>
                  <ProductFilledButton density="panel" icon={FolderOpen} onClick={() => props.onOpenStorage?.()}>{message('storagePanel.title')}</ProductFilledButton>
                </Show>
              </div>
            </Show>
            <AssetFolderRows rows={shownFolders().map((entry) => ({ id: entry.id, label: entry.title,
              count: entry.folder?.count === undefined ? undefined : formatNumber(entry.folder.count), tooltip: entry.folder?.path }))}
              icon={Folder} label={message('assets.folders.label')}
              scope={JSON.stringify([selectedId(), folder()])} onOpen={(id) => { const entry = shownFolders().find((candidate) => candidate.id === id); if (entry) openFolder(entry) }} />
          </>
        }}
        renderState={(state) => (loading() && state.kind !== 'loading') || (discoveryError() && mounts().length === 0)
          ? <></> : assetState(state, message, widenSearch(), widerLabel())}
      />
    </Show>
    </ProductPanelNavigation>
  </div>
}

export function assetsPanel(context: {
  message: (key: string) => string
  component: PanelDescriptor['component']
}): PanelDescriptor {
  return {
    id: 'assets',
    get title() { return context.message('shell.panel.assets.title') },
    icon: Images,
    get description() { return context.message('shell.panel.assets.description') },
    get ariaLabel() { return context.message('shell.panel.assets.title') },
    placement: 'dock',
    allowedPlacements: ['dock', 'rail', 'bottom', 'floating', 'window'],
    order: 15,
    toggleTestId: 'assets-toggle',
    component: context.component,
  }
}
