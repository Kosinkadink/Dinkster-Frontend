import { createEffect, createMemo, createSignal, For, onCleanup, onMount, Show, untrack } from 'solid-js'
import type { DinksterConnection, MountDescriptor } from '@dinkster/client'
import type { CollectionPageRequest, CollectionSource, MessageParams } from '@dinkster/core'
import { PageLoadError, ProductLoading, ProductMenu, ProductNotice, ProductPanelMessage, ProductProgress, ProductSegmented, ProductButton } from '@dinkster/ui'
import Grid2X2 from 'lucide-solid/icons/grid-2x2'
import List from 'lucide-solid/icons/list'
import FolderOpen from 'lucide-solid/icons/folder-open'
import { CollectionPanel, type CollectionPanelState } from './CollectionPanel.js'
import { assetCollectionSource, assetItemOf } from './asset-browser/collection-adapter.js'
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
import Folder from 'lucide-solid/icons/folder'
import RotateCcw from 'lucide-solid/icons/rotate-ccw'
import Search from 'lucide-solid/icons/search'

type AssetMessage = (key: string, params?: MessageParams) => string

function AssetBreadcrumbs(props: { readonly folder: string; readonly navigate: (path: string) => void }) {
  const message = useAppMessage()
  const parts = () => props.folder.split('/').filter(Boolean)
  const [hidden, setHidden] = createSignal(0)
  let path!: HTMLDivElement
  let current!: HTMLSpanElement
  let separator!: HTMLSpanElement
  let menu!: HTMLSpanElement
  const measure = () => {
    const parents = [...path.querySelectorAll<HTMLElement>('.asset-path-parent')]
    const gap = parseFloat(getComputedStyle(path).columnGap) || 0
    const widths = parents.map((parent) => parent.getBoundingClientRect().width)
    let width = widths.reduce((sum, value) => sum + value, 0) + current.scrollWidth
      + separator.getBoundingClientRect().width + gap * (parents.length + 1)
    let count = 0
    if (width > path.clientWidth && parents.length > 0) {
      width += menu.getBoundingClientRect().width + gap
      while (count < parents.length && width > path.clientWidth) {
        width -= widths[count]! + gap
        count++
      }
    }
    setHidden(count)
  }
  createEffect(() => { props.folder; queueMicrotask(measure) })
  onMount(() => {
    const observer = new ResizeObserver(measure)
    observer.observe(path)
    onCleanup(() => observer.disconnect())
  })
  return <div ref={path} class="asset-path-segments">
    <For each={parts().slice(0, -1)}>{(part, index) => <span class="asset-path-parent" data-hidden={index() < hidden() ? '' : undefined} inert={index() < hidden()}>
      <span aria-hidden="true">/</span>
      <ProductButton density="panel" icon={Folder} onClick={() => props.navigate(parts().slice(0, index() + 1).join('/'))}>{part}</ProductButton>
    </span>}</For>
    <Show when={parts().length > 1}><span ref={menu} class="asset-path-parents" data-hidden={hidden() === 0 ? '' : undefined} inert={hidden() === 0}>
      <span aria-hidden="true">/</span>
      <ProductMenu label={message('assets.path.parents')} labelContent="..." fill="quiet"
        items={parts().slice(0, hidden()).map((part, index) => ({ label: part,
          onSelect: () => props.navigate(parts().slice(0, index + 1).join('/')) })).reverse()} />
    </span></Show>
    <span ref={separator} aria-hidden="true">{parts().length > 0 ? '/' : ''}</span>
    <span ref={current} class="asset-path-current" aria-current="page" data-tooltip-label={parts().at(-1)} data-tooltip-visible-label>{parts().at(-1)}</span>
  </div>
}

function assetState(state: CollectionPanelState, message: AssetMessage, widen?: () => void, widerLabel?: string) {
  if (state.kind === 'loading') return <ProductLoading label={message('assets.state.loading.title')} />
  if (state.kind === 'error') return <ProductNotice tone="error">{message('assets.state.error.title')}{state.message ? `: ${state.message}` : ''}</ProductNotice>
  if (state.kind === 'no-match') {
    const action = widen && widerLabel ? <ProductButton density="panel" icon={Search} onClick={widen}>{widerLabel}</ProductButton> : undefined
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
        setDiscoveryError(pageLoadFailure(reason, message('panel.assetsLoadFailed'), message('request.access.assets')))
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
        <ProductButton density="panel" icon={FolderOpen} onClick={() => props.onOpenStorage?.()}>{message('storageSettings.openStorage')}</ProductButton>
      } />
    </Show>
    <Show when={discoveryError()} keyed>{(failure) =>
      <ProductPanelMessage testId="assets-error" tone="error" message={failure.message} action={failure.retryable
        ? <ProductButton density="panel" icon={RotateCcw} data-testid="assets-retry" onClick={() => setRetryTick((tick) => tick + 1)}>{message('common.tryAgain')}</ProductButton> : undefined} />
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
      <CollectionPanel sources={sources()} pageSize={60} pagination="scroll" virtualize recursive={recursive()} sort={sort()}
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
        countLabel={(count, total) => message('assets.result.total', { count, total })}
        errorMessage={message('panel.assetsLoadFailed')}
        toolbarActions={() => <ProductSelect testId="asset-sort-select" ariaLabel={message('assets.order.label')} selectedId={sort()}
          options={(['newest', 'name', 'path'] as const).map((value) => ({ id: value, label: message(`assets.order.${value}`), value }))}
          onSelect={(option) => setSort(option.value)} />}
        navigation={({ selectedId, select, folder, navigate, mode, setMode }) => {
          let appliedFocus: { readonly mountId: string } | undefined
          const [wrap, setWrap] = createSignal(true)
          let path!: HTMLElement
          let source!: HTMLDivElement
          let depth: HTMLDivElement | undefined
          let views!: HTMLDivElement
          const measure = () => {
            const gap = parseFloat(getComputedStyle(path).columnGap) || 0
            setWrap(path.clientWidth < source.getBoundingClientRect().width + 120
              + (depth?.getBoundingClientRect().width ?? 0) + views.getBoundingClientRect().width + gap * 3)
          }
          onMount(() => {
            const observer = new ResizeObserver(measure)
            observer.observe(path); observer.observe(source); observer.observe(views)
            measure()
            onCleanup(() => observer.disconnect())
          })
          createEffect(() => { selectedId(); queueMicrotask(measure) })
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
          <nav ref={path} class="asset-path" data-scoped={selectedId() !== 'all-mounts'} data-wrap={wrap()} aria-label={message('collection.folder.ariaLabel')}>
            <div ref={source} class="asset-path-source">
            <Show when={mounts().length !== 1} fallback={<Show when={folder() !== ''} fallback={<span class="asset-source-name">{mounts()[0]?.id}</span>}>
              <ProductButton density="panel" icon={Folder} onClick={() => navigate('')}>{mounts()[0]?.id ?? ''}</ProductButton>
            </Show>}>
            <ProductSelect class="asset-source-select" testId="asset-source-select" ariaLabel={message('assets.mounts.label')}
              selectedId={selectedId()} selectedLabel={sources().find((source) => source.id === selectedId())?.label}
              options={sources().map((source) => {
                const count = mounts().find((mount) => source.id === `mount:${mount.id}`)?.entryCount
                return { id: source.id, label: `${source.label}${count === undefined ? '' : ` ${count}`}`, value: source.id,
                  labelContent: count === undefined ? source.label : <>{source.label} <span class="asset-mount-count">{count}</span></> }
              })}
              onReselect={() => navigate('')}
              onSelect={(option) => { setRecursive(true); select(option.value) }} />
            </Show>
            </div>
            <Show when={selectedId() !== 'all-mounts'}><AssetBreadcrumbs folder={folder()} navigate={navigate} /></Show>
            <Show when={selectedId() !== 'all-mounts'}>
              <div ref={depth} class="asset-path-depth">
              <ProductSegmented label={message('assets.depth.label')} value={String(recursive())} onChange={(value) => setRecursive(value === 'true')}
                options={[{ value: 'false', label: message('assets.depth.this') }, { value: 'true', label: message('assets.depth.subfolders') }]} />
              </div>
            </Show>
            <div ref={views} class="asset-view-switch" role="group" aria-label={message('assets.view.label')}>
              <ProductSegmented label={message('assets.view.label')} value={mode()} onChange={(value) => setMode(value as 'list' | 'grid')}
                options={[{ value: 'list', label: message('assets.view.list'), icon: List }, { value: 'grid', label: message('assets.view.grid'), icon: Grid2X2 }]} />
            </div>
          </nav>
        </>}}
        renderState={(state) => loading() && state.kind !== 'loading' ? <></> : assetState(state, message, widenSearch(), widerLabel())}
        entryContent={(entry, _selected, scope) => {
          const folder = () => {
            const path = assetItemOf(entry())?.virtualPath?.replace(/^mounts\//, '').split('/').slice(0, -1) ?? []
            if (scope.sourceId() === 'all-mounts') return path.join('/')
            if (!recursive()) return undefined
            return path.slice(1 + scope.folder().split('/').filter(Boolean).length).join('/')
          }
          return <AssetEntryContent entry={entry()} folder={folder()} />
        }}
        detailPlacement="inline" detailRail={(entry) => <Show when={entry}>{(selected) => <AssetEntrySelection entry={selected()} adapters={adapters()}
          backendId={props.backendId} connection={props.connection} backendUrl={props.baseUrl ?? ''} backendLabel={props.backendLabel} />}</Show>}
      />
    </Show>
  </div>
}
