import { createEffect, createMemo, createSignal, createUniqueId, For, onCleanup, Show, untrack } from 'solid-js'
import type { DinksterConnection, ModelDownloadJob, ModelSettingsState, MountDescriptor } from '@dinkster/client'
import { formatByteProgress, formatByteSize, type ReadonlySignal } from '@dinkster/core'
import { PageLoadError, ProductButton, ProductConfirmation, ProductErrorBanner, ProductModelList, ProductPanelMessage, ProductProgress, ProductTextButton, type ProductModel } from '@dinkster/ui'
import { RotateCw } from 'lucide-solid'
import { SearchInput } from './SearchSurface.js'
import { ProductSelect } from './ProductSelect.js'
import { ProductEmptyState } from './ProductSurfaces.js'
import { useAppMessage, useModelKindLabel } from './locale.js'
import { mountAssetSource } from './asset-browser/mountAssetSource.js'
import { localMountScanAdapter } from './asset-browser/local-mount-logical-model.js'
import { ingestLogicalModels } from './asset-browser/logical-model-merge.js'
import { logicalModelVariantName } from './asset-browser/logical-model-collection-source.js'
import { committableAssetRef, type CanonicalAssetRef } from './asset-browser/helpers.js'
import type { LogicalModel, LogicalModelVariant } from './asset-browser/logical-model.js'
import type { AssetBrowserItem } from './asset-browser/types.js'
import { FolderPath } from './FolderPath.js'
import { useSignal } from './solid-adapter.js'
import { pageLoadFailure } from './request-failure.js'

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
  const [settings, setSettings] = createSignal<ModelSettingsState>()
  const [mounts, setMounts] = createSignal<readonly MountDescriptor[]>([])
  const [models, setModels] = createSignal<readonly LogicalModel[]>([])
  const [jobs, setJobs] = createSignal<readonly ModelDownloadJob[]>([])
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
  const [confirmation, setConfirmation] = createSignal<{
    readonly modelId: string
    readonly versionId: string
    readonly name: string
    readonly kind: string
    readonly asset: CanonicalAssetRef
  }>()
  const [hideError, setHideError] = createSignal(false)
  const cancelHide = () => {
    setConfirmation(undefined)
    setHideError(false)
    setBusy(false)
  }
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
        .map((mount) => mountAssetSource(connection, mount.id))
      const failedSources = new Set<string>()
      const cached = await Promise.all(sources.map(async (source) => {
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
        return { ...source, page: async () => ({ items }) }
      }))
      const items = (await Promise.all(cached.map((source) => source.page()))).flatMap((page) => page.items)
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
    cancelHide()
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
  const localRef = (model: LogicalModel, variant: LogicalModelVariant) => {
    const providers = new Set(providersFor(variant).flatMap((location) => location.mounts.map((mount) => `mount:${mount}`)))
    const item = observed().find((candidate) => candidate.kind === model.kind && candidate.digest === variant.digest && providers.has(candidate.source.id))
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
  const versionName = (model: LogicalModel, variant: LogicalModelVariant) => {
    const distinct = (name: (candidate: LogicalModelVariant) => string | undefined) => {
      const value = name(variant)
      return value && model.variants.every((other) => other === variant || name(other) !== value) ? value : undefined
    }
    return distinct((candidate) => candidate.precision)
      || distinct((candidate) => providersFor(candidate).map((location) => location.id).join(', '))
      || localRef(model, variant)?.virtualPath.replace(/^(?:mounts|model-files)\/[^/]+\//, '')
      || jobFor(model, variant)?.file || logicalModelVariantName(variant)
  }
  const rows = createMemo<readonly ProductModel[]>(() => visible().map((model) => ({
    id: JSON.stringify([model.kind, model.logicalId]), name: model.displayName, kind: kind() === '' ? kindLabel(model.kind) : '',
    versions: model.variants.map((variant) => {
      const job = jobFor(model, variant)
      const installed = localRef(model, variant) !== undefined
      const name = versionName(model, variant)
      const file = localRef(model, variant)?.virtualPath.replace(/^(?:mounts|model-files)\/[^/]+\//, '') || job?.file || logicalModelVariantName(variant)
      const aliases = [...new Set(model.aliases)].filter((alias) =>
        !/^(?:mounts|model-files)\//.test(alias) && alias !== name && alias !== file && alias !== localRef(model, variant)?.name)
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
          { label: message('library.models.file'), value: <FolderPath value={file} /> },
          { label: message('library.models.folder'), value: providersFor(variant).map((location) => location.id).join(', ') },
          ...(aliases.length ? [{ label: message('library.models.aliases'), value: <For each={aliases}>{(alias) => <FolderPath value={alias} />}</For> }] : []),
        ],
      }
    }),
  })))
  const resolve = (modelId: string, versionId: string) => {
    const model = visible().find((candidate) => JSON.stringify([candidate.kind, candidate.logicalId]) === modelId)
    const variant = model?.variants.find((candidate) => versionKey(candidate) === versionId)
    return model && variant ? { model, variant } : undefined
  }
  createEffect(() => {
    query(); kind(); folder()
    cancelHide()
  })
  const askHide = (modelId: string, versionId: string) => {
    const selected = resolve(modelId, versionId)
    if (!selected) return
    const asset = localRef(selected.model, selected.variant)
    if (!asset) return
    setHideError(false)
    setConfirmation({ modelId, versionId, name: selected.model.displayName, kind: selected.model.kind, asset })
  }
  const hide = async () => {
    const selected = confirmation()
    if (!selected || busy()) return
    const owner = generation
    const connection = props.connection
    const current = () => owner === generation && confirmation() === selected
    setBusy(true)
    setHideError(false)
    try {
      await connection.hideModel(selected.asset, selected.kind)
      if (!current()) return
      cancelHide()
      await load(connection)
    } catch {
      if (current()) setHideError(true)
    } finally { if (current()) setBusy(false) }
  }
  const copyName = async (modelId: string, versionId: string) => {
    const selected = resolve(modelId, versionId)
    if (!selected) return
    const owner = generation
    try {
      await navigator.clipboard.writeText(localRef(selected.model, selected.variant)?.name ?? selected.model.displayName)
    } catch (cause) {
      if (owner === generation) setError(cause instanceof Error ? cause.message : String(cause))
    }
  }
  const folderCount = () => new Set(visible().flatMap((model) => model.variants.flatMap((variant) => providersFor(variant).map((location) => location.id)))).size
  return <section class="library-models" aria-label={message('library.models.title')} aria-busy={loading() || busy()}>
    <Show when={error()}>{(detail) => <ProductErrorBanner onDismiss={() => setError('')}>{detail()}</ProductErrorBanner>}</Show>
    <Show when={!loadFailed()} fallback={<ProductPanelMessage tone="error" message={loadFailed()!.message} action={
      loadFailed()!.retryable ? <ProductTextButton label={message('common.tryAgain')} onClick={() => { void load(props.connection) }} /> : undefined
    } />}>
    <Show when={!loading()} fallback={<ProductEmptyState tone="loading" title={message('library.models.loading')} />}>
      <Show when={locations().length > 0} fallback={<ProductEmptyState title={message('library.models.empty')} action={
        <ProductTextButton onClick={props.onAddModelFolder} label={message('library.models.addFolder')} />
      } />}>
        <div class="library-model-filters">
          <div class="model-search-row">
            <SearchInput ariaLabel={message('library.search', { source: message('library.models.title').toLocaleLowerCase() })}
              placeholder={message('library.search', { source: message('library.models.title').toLocaleLowerCase() })}
              value={query()} controls={resultsId} describedBy="" busy={loading()} variant="toolbar"
              onClear={() => setQuery('')} onInput={(event) => setQuery(event.currentTarget.value)} onKeyDown={() => {}} />
            <ProductTextButton icon={RotateCw} label={message('assets.models.refresh')} disabled={loading()}
              onClick={() => { void load(props.connection) }} />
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
            action={failure.retryable ? <ProductTextButton label={message('common.tryAgain')} onClick={() => { void load(props.connection) }} /> : undefined} />}</Show>
          <Show when={rows().length > 0} fallback={<Show when={!reading() && !partialError()}><ProductEmptyState title={message('library.models.noMatch')} /></Show>}>
            <ProductModelList label={message('library.models.title')} models={rows()}
              onDownload={(modelId, versionId) => {
                const selected = resolve(modelId, versionId)
                const job = selected && jobFor(selected.model, selected.variant)
                if (job && (job.status === 'failed' || job.status === 'cancelled')) props.onDownload?.(job)
              }}
              onSelect={(modelId, versionId) => {
                const current = confirmation()
                if (current && (current.modelId !== modelId || current.versionId !== versionId)) cancelHide()
              }}
              onShowFolder={(modelId, versionId) => {
                const selected = resolve(modelId, versionId)
                if (selected) props.onOpenStorage(providersFor(selected.variant)[0]?.id)
              }}
              onCopyName={(modelId, versionId) => { void copyName(modelId, versionId) }}
              onHide={askHide}
              renderActions={(modelId, versionId) => {
                const current = confirmation()
                if (!current || current.modelId !== modelId || current.versionId !== versionId) return undefined
                return <ProductConfirmation surface="inherit"
                  title={message('modelVisibility.hideTitle', { name: current.name })}
                  consequence={message('modelVisibility.confirm')}
                  actionLabel={message('modelVisibility.hide')} intent="remove"
                  pending={busy()} error={hideError() ? message('modelVisibility.error') : undefined}
                  onCancel={cancelHide} onConfirm={() => { void hide() }} />
              }} />
          </Show>
        </div>
        <Show when={!partialError()}><footer class="library-model-footer">{message('library.models.count', {
          models: message(visible().length === 1 ? 'library.models.oneModel' : 'library.models.manyModels', { count: visible().length }),
          folders: message(folderCount() === 1 ? 'library.models.oneFolder' : 'library.models.manyFolders', { count: folderCount() }),
        })}</footer></Show>
      </Show>
    </Show>
    </Show>
  </section>
}
