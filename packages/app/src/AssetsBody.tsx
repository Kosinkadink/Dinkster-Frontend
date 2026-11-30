import { createEffect, createMemo, createSignal, For, onCleanup, Show, untrack } from 'solid-js'
import type { DinksterConnection, MountDescriptor } from '@dinkster/client'
import type { CollectionPageRequest, CollectionSource, MessageParams } from '@dinkster/core'
import { PageLoadError, ProductIconButton, ProductLoading, ProductNotice, ProductPanelMessage, ProductProgress, ProductSegmented, ProductTextButton } from '@dinkster/ui'
import { Grid2X2, List } from 'lucide-solid'
import { CollectionPanel, type CollectionPanelState } from './CollectionPanel.js'
import { assetCollectionSource } from './asset-browser/collection-adapter.js'
import { VIEW_PREFERENCE_KEY } from './asset-browser/helpers.js'
import { mountAssetSource } from './asset-browser/mountAssetSource.js'
import { AssetEntryContent } from './asset-browser/presentation.js'
import { AssetEntrySelection } from './asset-browser/rail.js'
import { useAppMessage } from './locale.js'
import { ProductSelect } from './ProductSelect.js'
import { ProductEmptyState } from './ProductSurfaces.js'
import { pageLoadFailure } from './request-failure.js'
import { activeProjectId } from './projects.js'
import { ASSET_DRAG_TYPE, draggableMediaAsset, type AssetDrag } from './asset-browser/drag.js'

type AssetMessage = (key: string, params?: MessageParams) => string

function assetState(state: CollectionPanelState, message: AssetMessage, widen?: () => void, widerLabel?: string) {
  if (state.kind === 'loading') return <ProductLoading label={message('assets.state.loading.title')} />
  if (state.kind === 'error') return <ProductNotice tone="error">{message('assets.state.error.title')}{state.message ? `: ${state.message}` : ''}</ProductNotice>
  if (state.kind === 'no-match') {
    const action = widen && widerLabel ? <ProductTextButton label={widerLabel} onClick={widen} /> : undefined
    return <ProductEmptyState title={message('assets.state.noMatch.title')} action={action} />
  }
  return <ProductEmptyState title={message('assets.state.empty.title')} />
}

export function AssetsBody(props: { readonly connection: DinksterConnection; readonly backendId: string; readonly baseUrl?: string; readonly backendLabel?: string; readonly onOpenStorage?: () => void; readonly mountFocus?: { readonly mountId: string } | undefined }) {
  const message = useAppMessage()
  const project = activeProjectId()
  const [mounts, setMounts] = createSignal<readonly MountDescriptor[]>([])
  const [loading, setLoading] = createSignal(true)
  const [discoveryError, setDiscoveryError] = createSignal<PageLoadError>()
  const [retryTick, setRetryTick] = createSignal(0)
  const [refreshTick, setRefreshTick] = createSignal(0)
  const [outputUnconfigured, setOutputUnconfigured] = createSignal(false)
  const [recursive, setRecursive] = createSignal(true)
  const [sort, setSort] = createSignal<NonNullable<CollectionPageRequest['sort']>>('newest')
  const [widenSearch, setWidenSearch] = createSignal<(() => void)>()
  const [widerLabel, setWiderLabel] = createSignal<string>()
  let finishDiscovery!: () => void
  const firstDiscovery = new Promise<void>((resolve) => { finishDiscovery = resolve })

  createEffect(() => {
    retryTick()
    const connection = props.connection
    let active = true
    let timer: ReturnType<typeof setTimeout> | undefined
    let generation = 0
    let scanning = false
    setMounts([]); setLoading(true); setDiscoveryError(undefined); setOutputUnconfigured(false)
    const discover = async (): Promise<void> => {
      const request = ++generation
      if (timer !== undefined) clearTimeout(timer)
      try {
        const settings = await connection.fetchMountSettings()
        if (!active || request !== generation) return
        const available = settings.mounts.filter((mount) => !mount.kind?.startsWith('model/')
          && (mount.state === 'ready' || mount.state === 'scanning'))
        setMounts(available)
        setOutputUnconfigured(settings.outputMount === undefined)
        setDiscoveryError(undefined)
        setLoading(false)
        scanning = settings.mounts.some((mount) => !mount.kind?.startsWith('model/')
          && (mount.state === 'pending' || mount.state === 'scanning'))
        if (scanning) {
          timer = setTimeout(() => { void discover() }, 1000)
        }
      } catch (reason: unknown) {
        if (!active || request !== generation) return
        setDiscoveryError(pageLoadFailure(reason, message('panel.assetsLoadFailed')))
        setLoading(false)
        if (scanning) timer = setTimeout(() => { void discover() }, 1000)
      } finally {
        finishDiscovery()
      }
    }
    const unsubscribe = connection.onEvent((event) => {
      if (event.kind === 'nodeOutput' || event.kind === 'completed') setRefreshTick((tick) => tick + 1)
    })
    const unsubscribeMounts = connection.onMountsChanged(() => { void discover() })
    void discover()
    onCleanup(() => {
      active = false
      unsubscribe(); unsubscribeMounts()
      if (timer !== undefined) clearTimeout(timer)
    })
  })

  const adapters = createMemo(() => [
    ...(mounts().length === 1 ? [] : [mountAssetSource(props.connection, mounts().map((mount) => mount.id))]),
    ...mounts().map((mount) => mountAssetSource(props.connection, mount.id)),
  ])
  const sources = createMemo((): readonly CollectionSource[] => {
    const connection = props.connection
    const owner = props.baseUrl ?? ''
    return adapters().map((adapter) => {
      const source = assetCollectionSource(adapter, { assetUrl: (digest) => connection.assetUrl(digest) })
      return {
        ...source,
        page: async (request) => {
          await firstDiscovery
          return { ...await source.page(request), owner }
        },
        label: adapter.id === 'all-mounts' ? message('assets.mounts.all') : adapter.label,
        filters: [],
      }
    })
  })

  return <div class="assets-panel" data-testid="assets-overlay">
    <Show when={outputUnconfigured()}>
      <ProductEmptyState testId="assets-output-unconfigured" title={message('outputMountSettings.none')} action={
        <ProductTextButton label={message('storageSettings.openStorage')} onClick={() => props.onOpenStorage?.()} />
      } />
    </Show>
    <Show when={discoveryError()} keyed>{(failure) =>
      <ProductPanelMessage testId="assets-error" tone="error" message={failure.message} action={failure.retryable
        ? <ProductTextButton data-testid="assets-retry" label={message('common.tryAgain')} onClick={() => setRetryTick((tick) => tick + 1)} /> : undefined} />
    }</Show>
    <For each={mounts().filter((mount) => mount.state === 'scanning')}>{(mount) => {
      const label = `${mount.id}: ${mount.scanProgress
        ? message('projectFolders.scanning', { done: mount.scanProgress.filesDone, total: mount.scanProgress.filesTotal })
        : message('assets.readingFolder')}`
      return <div class="asset-scan-progress" data-testid="assets-reading-folder" role="status">
        <span>{label}</span>
        <ProductProgress label={label} value={mount.scanProgress && mount.scanProgress.filesTotal > 0
          ? mount.scanProgress.filesDone / mount.scanProgress.filesTotal : undefined} />
      </div>
    }}</For>
    <Show when={!discoveryError() || mounts().length > 0}>
      <CollectionPanel sources={sources()} pageSize={60} pagination="scroll" recursive={recursive()} sort={sort()}
        drag={{
          enabled: (entry, owner) => owner === (props.baseUrl ?? '') && activeProjectId() === project && draggableMediaAsset(entry) !== undefined,
          start: (entry, event, owner) => {
            const asset = draggableMediaAsset(entry)
            if (!asset || !event.dataTransfer || owner !== (props.baseUrl ?? '') || activeProjectId() !== project) { event.preventDefault(); return }
            const data: AssetDrag = { project, baseUrl: owner, asset }
            event.dataTransfer.setData(ASSET_DRAG_TYPE, JSON.stringify(data))
            event.dataTransfer.effectAllowed = 'copy'
          },
        }}
        refreshTick={refreshTick} modeKey={VIEW_PREFERENCE_KEY} searchPriority="primary"
        searchLabel={message('assets.search')} searchPlaceholder={message('assets.search')}
        errorMessage={message('panel.assetsLoadFailed')}
        toolbarActions={() => <ProductSelect testId="asset-sort-select" ariaLabel={message('assets.order.label')} selectedId={sort()}
          options={(['newest', 'name', 'path'] as const).map((value) => ({ id: value, label: message(`assets.order.${value}`), value }))}
          onSelect={(option) => setSort(option.value)} />}
        navigation={({ selectedId, select, folder, navigate, mode, setMode }) => {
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
          return <>
          <nav class="asset-path" aria-label={message('collection.folder.ariaLabel')}>
            <Show when={mounts().length !== 1} fallback={<Show when={folder() !== ''} fallback={<span class="asset-source-name">{mounts()[0]?.id}</span>}>
              <ProductTextButton label={mounts()[0]?.id ?? ''} onClick={() => navigate('')} />
            </Show>}>
            <ProductSelect class="asset-source-select" testId="asset-source-select" ariaLabel={message('assets.mounts.label')}
              selectedId={selectedId()} selectedLabel={sources().find((source) => source.id === selectedId())?.label}
              options={sources().map((source) => {
                const count = mounts().find((mount) => source.id === `mount:${mount.id}`)?.entryCount
                return { id: source.id, label: `${source.label}${count === undefined ? '' : ` (${count})`}`, value: source.id }
              })}
              onReselect={() => navigate('')}
              onSelect={(option) => { setRecursive(true); select(option.value) }} />
            </Show>
            <div class="asset-path-segments"><For each={folder().split('/').filter(Boolean)}>{(part, index) => <>
              <span aria-hidden="true">/</span>
              <Show when={index() < folder().split('/').length - 1} fallback={<span aria-current="page">{part}</span>}>
                <ProductTextButton label={part} onClick={() => navigate(folder().split('/').slice(0, index() + 1).join('/'))} />
              </Show>
            </>}</For></div>
            <Show when={selectedId() !== 'all-mounts'}>
              <ProductSegmented label={message('assets.depth.label')} value={String(recursive())} onChange={(value) => setRecursive(value === 'true')}
                options={[{ value: 'false', label: message('assets.depth.this') }, { value: 'true', label: message('assets.depth.subfolders') }]} />
            </Show>
            <div class="asset-view-switch" role="group" aria-label={message('assets.view.label')}>
              <ProductIconButton icon={List} label={message('assets.view.names')} aria-pressed={mode() === 'list'} onClick={() => setMode('list')} />
              <ProductIconButton icon={Grid2X2} label={message('assets.view.pictures')} aria-pressed={mode() === 'grid'} onClick={() => setMode('grid')} />
            </div>
          </nav>
        </>}}
        renderState={(state) => loading() && state.kind !== 'loading' ? <></> : assetState(state, message, widenSearch(), widerLabel())} entryContent={(entry) => <AssetEntryContent entry={entry()} />}
        detailPlacement="inline" detailRail={(entry) => <Show when={entry}>{(selected) => <AssetEntrySelection entry={selected()} adapters={adapters()}
          backendId={props.backendId} connection={props.connection} backendUrl={props.baseUrl ?? ''} backendLabel={props.backendLabel} />}</Show>}
      />
    </Show>
  </div>
}
