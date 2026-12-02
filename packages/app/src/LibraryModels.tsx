import { createEffect, createMemo, createSignal, createUniqueId, For, onCleanup, Show, untrack } from 'solid-js'
import type { DinksterConnection, ModelDownloadJob, ModelSettingsState, MountDescriptor } from '@dinkster/client'
import { formatByteProgress, formatByteSize, type ReadonlySignal } from '@dinkster/core'
import { copyText, PageLoadError, ProductErrorBanner, ProductModelList, ProductPanelMessage, ProductProgress, ProductButton, ProductToast, type ProductModel, type ProductToastNotification } from '@dinkster/ui'
import { Folder, RotateCw } from 'lucide-solid'
import { SearchInput } from './SearchSurface.js'
import { ProductSelect } from './ProductSelect.js'
import { ProductEmptyState } from './ProductSurfaces.js'
import { useAppMessage, useModelKindLabel } from './locale.js'
import { mountAssetSource } from './asset-browser/mountAssetSource.js'
import { localMountScanAdapter } from './asset-browser/local-mount-logical-model.js'
import { ingestLogicalModels } from './asset-browser/logical-model-merge.js'
import { logicalModelVariantName, modelOtherNames, modelVersionName } from './asset-browser/logical-model-collection-source.js'
import { committableAssetRef } from './asset-browser/helpers.js'
import type { LogicalModel, LogicalModelVariant } from './asset-browser/logical-model.js'
import type { AssetBrowserItem, AssetSourceAdapter } from './asset-browser/types.js'
import { FolderPath } from './FolderPath.js'
import { useSignal } from './solid-adapter.js'
import { pageLoadFailure } from './request-failure.js'
import RotateCcw from 'lucide-solid/icons/rotate-ccw'
import Undo2 from 'lucide-solid/icons/undo-2'

export function LibraryModels(props: {
  readonly connection: DinksterConnection
  readonly downloadJobs?: ReadonlySignal<readonly ModelDownloadJob[]>
  readonly onDownload?: (job: ModelDownloadJob) => void
  readonly focus?: { readonly modelLocationId: string } | undefined
  readonly onOpenStorage: (locationId?: string) => void
  readonly onAddModelFolder: () => void
}) {
  const message = useAppMessage()
  const kindLabel = useModelKindLabel()
  const rowKindLabel = useModelKindLabel('singular')
  const [settings, setSettings] = createSignal<ModelSettingsState>()
  const [mounts, setMounts] = createSignal<readonly MountDescriptor[]>([])
  const [models, setModels] = createSignal<readonly LogicalModel[]>([])
  const [jobs, setJobs] = createSignal<readonly ModelDownloadJob[]>([], {
    equals: (previous, next) => JSON.stringify(previous) === JSON.stringify(next),
  })
  const [observed, setObserved] = createSignal<readonly AssetBrowserItem[]>([])
  const [query, setQuery] = createSignal('')
  const resultsId = createUniqueId()
  const [kind, setKind] = createSignal('')
  const [folder, setFolder] = createSignal('')
  const [loading, setLoading] = createSignal(true)
  const [error, setError] = createSignal('')
  const [partialError, setPartialError] = createSignal<PageLoadError>()
  const [loadFailed, setLoadFailed] = createSignal<PageLoadError>()
  const [busy, setBusy] = createSignal(false)
  const [notification, setNotification] = createSignal<ProductToastNotification>()
  let generation = 0
  let request = 0
  let controller: AbortController | undefined
  let appliedFocus: typeof props.focus

  createEffect(() => {
    const inventory = props.downloadJobs
    setJobs(inventory?.get() ?? [])
    if (inventory) onCleanup(inventory.subscribe(setJobs))
  })

  const load = async (connection: DinksterConnection): Promise<void> => {
    const owner = generation
    const sequence = ++request
    controller?.abort()
    const abort = new AbortController()
    controller = abort
    setPartialError(undefined)
    const current = () => owner === generation && sequence === request && !abort.signal.aborted
    try {
      const [nextSettings, discovered] = await Promise.all([connection.fetchModelSettings(), connection.listMounts()])
      if (!current()) return
      setSettings(nextSettings)
      setMounts(discovered)
      const allowed = new Set(nextSettings.locations.filter((location) => location.enabled).flatMap((location) => location.mounts))
      const sources = discovered.filter((mount) => allowed.has(mount.id) && (mount.state === 'ready' || mount.state === 'scanning'))
        .filter((mount) => mount.state !== 'ready' || mount.entryCount !== 0)
        .map((mount) => mountAssetSource(connection, mount.id))
      const failedSources = new Set<string>()
      const cached: AssetSourceAdapter[] = []
      const pending = sources.entries()
      await Promise.all(Array.from({ length: Math.min(4, sources.length) }, async () => {
        for (const [index, source] of pending) {
          const items: AssetBrowserItem[] = []
          let cursor: string | undefined
          try {
            do {
              abort.signal.throwIfAborted()
              const page = await source.page({ query: '', recursive: true, limit: 200, signal: abort.signal, ...(cursor ? { cursor } : {}) })
              items.push(...page.items)
              cursor = page.cursor
            } while (cursor !== undefined)
          } catch {
            abort.signal.throwIfAborted()
            failedSources.add(source.id)
          }
          cached[index] = { ...source, page: async () => ({ items }) }
        }
      }))
      const items = (await Promise.all(cached.map((source) => source.page({ query: '', limit: 200 })))).flatMap((page) => page.items)
      const kinds = [...new Set(items.flatMap((item) => item.kind?.startsWith('model/') ? [item.kind] : []))]
      const adapters = await Promise.all(kinds.map((value) => localMountScanAdapter(cached, value, [], { signal: abort.signal })))
      if (!current()) return
      setObserved(items)
      setModels(adapters.flatMap((adapter) => ingestLogicalModels([adapter]).models))
      setPartialError(failedSources.size > 0 ? new PageLoadError(failedSources.size === sources.length
        ? message('panel.modelsLoadFailed')
        : message('assets.models.partialFailure', { folders: nextSettings.locations
          .filter((location) => location.mounts.some((id) => failedSources.has(`mount:${id}`)))
          .map((location) => location.id).join(', ') }), true) : undefined)
      setLoadFailed(undefined)
    } catch (cause) {
      if (current()) setLoadFailed(pageLoadFailure(cause, message('panel.modelsLoadFailed')))
    } finally {
      if (current()) setLoading(false)
    }
  }
  createEffect(() => {
    const connection = props.connection
    useSignal(connection.principalGeneration)()
    generation++
    appliedFocus = undefined
    setSettings(undefined)
    setMounts([])
    setModels([])
    setObserved([])
    setQuery('')
    setKind('')
    setFolder('')
    setLoading(true)
    setError('')
    setPartialError(undefined)
    setLoadFailed(undefined)
    setNotification(undefined)
    setBusy(false)
    onCleanup(connection.onMountsChanged(() => { void load(connection) }))
    onCleanup(() => { generation++; controller?.abort() })
    untrack(() => { void load(connection) })
  })
  const completedJobs = createMemo(() => JSON.stringify(jobs().filter((job) => job.status === 'completed')
    .map((job) => [job.jobId, job.indexingPending ?? false])))
  createEffect(() => {
    const completed = completedJobs()
    const connection = props.connection
    if (completed !== '[]') untrack(() => { void load(connection) })
  })
  const locations = createMemo(() => {
    const configured = settings()?.locations ?? []
    const destinations = new Map(jobs().filter((job) => job.status !== 'completed').map((job) => [job.mount, job]))
    return [
      ...configured.filter((location) => location.enabled || location.mounts.some((mount) => destinations.has(mount))),
      ...[...destinations.values()].filter((job) => !configured.some((location) => location.mounts.includes(job.mount)))
        .map((job) => ({ id: job.mount, mounts: [job.mount], path: job.destination.replace(/[\\/][^\\/]*$/, '') })),
    ]
  })
  const reading = createMemo(() => {
    const readers = mounts().filter((mount) => mount.state === 'scanning' && locations().some((location) =>
      (folder() === '' || location.id === folder()) && location.mounts.includes(mount.id)))
    return readers.length === 0 ? undefined : readers.reduce((sum, mount) => ({
      filesDone: sum.filesDone + (mount.scanProgress?.filesDone ?? 0), filesTotal: sum.filesTotal + (mount.scanProgress?.filesTotal ?? 0),
      bytesDone: sum.bytesDone + (mount.scanProgress?.bytesDone ?? 0), bytesTotal: sum.bytesTotal + (mount.scanProgress?.bytesTotal ?? 0),
      waitingForRun: sum.waitingForRun && mount.scanProgress?.waitingForRun === true,
    }), { filesDone: 0, filesTotal: 0, bytesDone: 0, bytesTotal: 0, waitingForRun: true })
  })
  const providersFor = (variant: LogicalModelVariant) => locations().filter((location) =>
    (folder() === '' || location.id === folder()) && variant.providers.some((provider) => location.mounts.some((mount) => provider.sourceId === `mount:${mount}`)))
  createEffect(() => {
    const focus = props.focus
    if (!settings() || focus === undefined || focus === appliedFocus) return
    appliedFocus = focus
    setQuery('')
    setKind('')
    setFolder(locations().some((location) => location.id === focus.modelLocationId) ? focus.modelLocationId : '')
  })
  createEffect(() => {
    if (settings() && folder() !== '' && !locations().some((location) => location.id === folder())) setFolder('')
  })
  const observedByDigest = createMemo(() => {
    const indexed = new Map<string, AssetBrowserItem[]>()
    for (const item of observed()) {
      const key = JSON.stringify([item.kind, item.digest])
      const entries = indexed.get(key)
      if (entries) entries.push(item)
      else indexed.set(key, [item])
    }
    return indexed
  })
  const localRef = (model: LogicalModel, variant: LogicalModelVariant) => {
    const providers = new Set(providersFor(variant).flatMap((location) => location.mounts.map((mount) => `mount:${mount}`)))
    const item = observedByDigest().get(JSON.stringify([model.kind, variant.digest]))?.find((candidate) => providers.has(candidate.source.id))
    return item ? committableAssetRef(item) : undefined
  }
  const currentJobs = createMemo(() => [...new Map(jobs().map((job) => [
    JSON.stringify([job.kind, job.name, job.digest ?? null, job.mount]), job,
  ])).values()].filter((job) => job.status !== 'completed'))
  const inventory = createMemo<readonly LogicalModel[]>(() => {
    const result = models().map((model) => ({ ...model, variants: [...model.variants] }))
    for (const job of currentJobs()) {
      if (!locations().some((location) => location.mounts.includes(job.mount))) continue
      let model = result.find((candidate) => candidate.kind === job.kind &&
        (candidate.displayName === job.name || candidate.aliases.includes(job.name)))
      if (!model) {
        model = { logicalId: `local-name:${job.name}`, displayName: job.name, kind: job.kind,
          aliases: [job.name], variants: [] }
        result.push(model)
      }
      const variantId = job.digest ?? `download:${job.name}`
      const index = model.variants.findIndex((variant) => variant.variantId === variantId && variant.digest === job.digest)
      const previous = model.variants[index]
      const provider = { sourceId: `mount:${job.mount}`, sourceKind: 'resolver' as const, label: job.mount }
      const variant: LogicalModelVariant = previous ? { ...previous,
        providers: [...previous.providers.filter((entry) => entry.sourceId !== provider.sourceId), provider],
      } : { variantId, logicalId: model.logicalId, size: job.size,
        ...(job.digest === undefined ? {} : { digest: job.digest }),
        providers: [provider], availability: 'downloadable', compatibility: { status: 'unknown' }, conflicts: [] }
      if (index < 0) model.variants.push(variant)
      else model.variants[index] = variant
    }
    return result
  })
  const jobFor = (model: LogicalModel, variant: LogicalModelVariant) => [...currentJobs()].reverse().find((job) =>
    job.kind === model.kind && job.digest === variant.digest &&
    (model.displayName === job.name || model.aliases.includes(job.name)) &&
    providersFor(variant).some((location) => location.mounts.includes(job.mount)))
  const visible = createMemo(() => inventory().flatMap((model) => {
    if (kind() !== '' && model.kind !== kind()) return []
    const search = query().trim().toLocaleLowerCase()
    if (search && ![model.displayName, ...model.aliases].some((name) => name.toLocaleLowerCase().includes(search))) return []
    const variants = model.variants.filter((variant) => providersFor(variant).length > 0)
    return variants.length ? [{ ...model, variants }] : []
  }).sort((left, right) => left.displayName.localeCompare(right.displayName)))
  const versionKey = (variant: LogicalModelVariant) => JSON.stringify([variant.variantId, variant.digest ?? null])
  const versionFile = (model: LogicalModel, variant: LogicalModelVariant) =>
    localRef(model, variant)?.virtualPath.replace(/^(?:mounts|model-files)\/[^/]+\//, '') || jobFor(model, variant)?.file || logicalModelVariantName(variant)
  const rows = createMemo<readonly ProductModel[]>(() => visible().map((model) => ({
    id: JSON.stringify([model.kind, model.logicalId]), name: model.displayName, kind: rowKindLabel(model.kind),
    versions: model.variants.map((variant) => {
      const job = jobFor(model, variant)
      const installed = localRef(model, variant) !== undefined
      const file = versionFile(model, variant)
      const name = modelVersionName(model, variant, (candidate) => providersFor(candidate).map((location) => location.id).join(', '), file)
      const aliases = modelOtherNames(model.aliases, variant, model.displayName, file)
      return {
        id: versionKey(variant), name,
        ...(variant.size !== undefined ? { size: formatByteSize(variant.size) } : {}),
        ...(variant.precision ? { precision: variant.precision } : {}),
        state: installed ? 'installed' : job?.status === 'failed' || job?.status === 'cancelled'
          ? 'not-downloaded' : job?.status === 'downloading' ? 'downloading' : 'checking',
        ...(!installed && job?.status === 'downloading' && job.size > 0 ? { progress: job.received / job.size } : {}),
        ...(!installed && job?.status === 'downloading' ? { message: job.size > 0
          ? message('library.models.downloadProgress', { percent: Math.round(job.received / job.size * 100), ...formatByteProgress(job.received, job.size) })
          : formatByteSize(job.received) } : {}),
        facts: [
          ...(installed ? [{ label: message('library.models.file'), get value() {
            const paths = [...new Set((observedByDigest().get(JSON.stringify([model.kind, variant.digest])) ?? []).map((item) => {
              const mount = mounts().find((candidate) => item.source.id === `mount:${candidate.id}`)
              const location = locations().find((candidate) => candidate.mounts.includes(mount?.id ?? ''))
              const root = location?.path.replaceAll('\\', '/').replace(/\/$/, '')
              const mounted = mount?.path?.replaceAll('\\', '/').replace(/\/$/, '')
              const folder = root && mounted?.startsWith(`${root}/`) ? mounted.slice(root.length + 1) : ''
              const relative = item.virtualPath?.replace(/^mounts\/[^/]+\//, '') ?? item.name
              return folder ? `${folder}/${relative}` : relative
            }))]
            return <For each={paths}>{(path) => <span class="library-model-file" dir="ltr">{path}</span>}</For>
          } }]
            : [{ label: message('library.models.file'), value: message('assets.logicalModel.notDownloaded') }]),
          { label: message('library.models.folder'), value: providersFor(variant).map((location) => location.id).join(', ') },
          ...(aliases.length ? [{ label: message('library.models.aliases'), get value() { return <For each={aliases}>{(alias) => <FolderPath value={alias} />}</For> } }] : []),
        ],
      }
    }),
  })))
  const resolve = (modelId: string, versionId: string) => {
    const model = visible().find((candidate) => JSON.stringify([candidate.kind, candidate.logicalId]) === modelId)
    const variant = model?.variants.find((candidate) => versionKey(candidate) === versionId)
    return model && variant ? { model, variant } : undefined
  }
  const hide = async (modelId: string, versionId: string) => {
    const selected = resolve(modelId, versionId)
    if (!selected || busy()) return
    const asset = localRef(selected.model, selected.variant)
    if (!asset) return
    const owner = generation
    const connection = props.connection
    const current = () => owner === generation
    setBusy(true)
    setError('')
    try {
      await connection.hideModel(asset, selected.model.kind)
      if (!current()) return
      const show = async () => {
        if (!current() || busy()) return
        setBusy(true)
        setError('')
        try {
          await connection.unhideModel(asset.digest)
          if (current()) await load(connection)
        } catch {
          if (current()) setError(message('modelVisibility.error'))
        } finally { if (current()) setBusy(false) }
      }
      await load(connection)
      if (current()) setNotification({ message: message('modelVisibility.hidden', { name: selected.model.displayName }),
        action: { label: message('modelVisibility.undo'), icon: Undo2, onSelect: () => { void show() } },
      })
    } catch {
      if (current()) setError(message('modelVisibility.error'))
    } finally { if (current()) setBusy(false) }
  }
  const copyName = async (modelId: string, versionId: string) => {
    const selected = resolve(modelId, versionId)
    if (!selected) return
    const owner = generation
    try {
      await copyText(localRef(selected.model, selected.variant)?.name ?? selected.model.displayName)
    } catch (cause) {
      if (owner === generation) setError(cause instanceof Error ? cause.message : String(cause))
    }
  }
  const folderCount = () => new Set(visible().flatMap((model) => model.variants.flatMap((variant) => providersFor(variant).map((location) => location.id)))).size
  return <section class="library-models" aria-label={message('library.models.title')} aria-busy={loading() || busy()}>
    <Show when={error()}>{(detail) => <ProductErrorBanner onDismiss={() => setError('')}>{detail()}</ProductErrorBanner>}</Show>
    <Show when={!loadFailed()} fallback={<ProductPanelMessage tone="error" message={loadFailed()!.message} action={
      loadFailed()!.retryable ? <ProductButton density="panel" icon={RotateCcw} onClick={() => { void load(props.connection) }}>{message('common.tryAgain')}</ProductButton> : undefined
    } />}>
    <Show when={!loading()} fallback={<ProductEmptyState tone="loading" title={message('library.models.loading')} />}>
      <Show when={locations().length > 0} fallback={<ProductEmptyState title={message('library.models.empty')} action={
        <ProductButton density="panel" icon={Folder} onClick={props.onAddModelFolder}>{message('library.models.addFolder')}</ProductButton>
      } />}>
        <div class="library-model-filters">
          <div class="model-search-row">
            <SearchInput ariaLabel={message('library.search', { source: message('library.models.title').toLocaleLowerCase() })}
              placeholder={message('library.search', { source: message('library.models.title').toLocaleLowerCase() })}
              value={query()} controls={resultsId} describedBy="" busy={loading()} variant="toolbar"
              onClear={() => setQuery('')} onInput={(event) => setQuery(event.currentTarget.value)} onKeyDown={() => {}} />
            <ProductButton density="panel" icon={RotateCw} disabled={loading()}
              onClick={() => { void load(props.connection) }}>{message('assets.models.refresh')}</ProductButton>
          </div>
          <ProductSelect ariaLabel={message('library.models.kind')} selectedId={kind()} options={[
            { id: '', label: message('library.models.allKinds'), value: '' },
            ...[...new Set(inventory().map((model) => model.kind))].sort().map((value) => ({ id: value, label: kindLabel(value), value })),
          ]} onSelect={(option) => setKind(option.value)} />
          <ProductSelect ariaLabel={message('library.models.folder')} selectedId={folder()} options={[
            { id: '', label: message('library.models.allFolders'), value: '' },
            ...locations().map((location) => ({ id: location.id, label: location.id, value: location.id })),
          ]} onSelect={(option) => setFolder(option.value)} />
        </div>
        <Show when={reading()}>
          {(progress) => <div role="status" class="dinkster-progress-group dinkster-metadata">
            <div class="dinkster-progress-caption">
              <span>{message('library.models.reading')}</span>
              <Show when={progress().waitingForRun} fallback={
                <Show when={progress().bytesTotal > 0}><span>{message('library.models.readCount', { done: progress().filesDone, total: progress().filesTotal })}</span></Show>
              }><span>{message('library.models.waitingForRun')}</span></Show>
            </div>
            <Show when={progress().bytesTotal > 0}>
              <ProductProgress label={message('library.models.reading')} value={progress().bytesDone / progress().bytesTotal} />
            </Show>
          </div>}
        </Show>
        <div class="library-model-items" id={resultsId}>
          <Show when={partialError()} keyed>{(failure) => <ProductPanelMessage tone="error" message={failure.message}
            action={failure.retryable ? <ProductButton density="panel" icon={RotateCcw} onClick={() => { void load(props.connection) }}>{message('common.tryAgain')}</ProductButton> : undefined} />}</Show>
          <Show when={rows().length > 0} fallback={<Show when={!reading() && !partialError()}><ProductEmptyState title={message('library.models.noMatch')} /></Show>}>
            <ProductModelList label={message('library.models.title')} models={rows()}
              onDownload={(modelId, versionId) => {
                const selected = resolve(modelId, versionId)
                const job = selected && jobFor(selected.model, selected.variant)
                if (job && (job.status === 'failed' || job.status === 'cancelled')) props.onDownload?.(job)
              }}
              onShowFolder={(modelId, versionId) => {
                const selected = resolve(modelId, versionId)
                if (selected) props.onOpenStorage(providersFor(selected.variant)[0]?.id)
              }}
              onCopyName={(modelId, versionId) => { void copyName(modelId, versionId) }}
              onHide={(modelId, versionId) => { void hide(modelId, versionId) }} />
          </Show>
        </div>
        <Show when={!partialError() && visible().length > 0}><footer class="library-model-footer">{message('library.models.count', {
          models: message(visible().length === 1 ? 'library.models.oneModel' : 'library.models.manyModels', { count: visible().length }),
          folders: message(folderCount() === 1 ? 'library.models.oneFolder' : 'library.models.manyFolders', { count: folderCount() }),
        })}</footer></Show>
      </Show>
    </Show>
    </Show>
    <ProductToast notification={notification()} onDismiss={() => setNotification(undefined)} />
  </section>
}
