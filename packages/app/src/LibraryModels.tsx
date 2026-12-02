import { createEffect, createMemo, createSignal, createUniqueId, Show } from 'solid-js'
import type { DinksterConnection, ModelDownloadJob } from '@dinkster/client'
import type { ReadonlySignal } from '@dinkster/core'
import { copyText, ProductErrorBanner, ProductModelList, ProductPanelMessage, ProductProgress, ProductButton, ProductToast, type ProductToastNotification } from '@dinkster/ui'
import { Folder, RotateCw } from 'lucide-solid'
import { SearchInput } from './SearchSurface.js'
import { ProductSelect } from './ProductSelect.js'
import { ProductEmptyState } from './ProductSurfaces.js'
import { useAppMessage, useModelKindLabel } from './locale.js'
import { createModelInventory } from './asset-browser/model-inventory.js'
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
  const [query, setQuery] = createSignal('')
  const resultsId = createUniqueId()
  const [kind, setKind] = createSignal('')
  const [folder, setFolder] = createSignal('')
  const [error, setError] = createSignal('')
  const [busy, setBusy] = createSignal(false)
  const [notification, setNotification] = createSignal<ProductToastNotification>()
  let generation = 0
  let appliedFocus: typeof props.focus
  const models = createModelInventory({
    connection: () => props.connection,
    downloadJobs: () => props.downloadJobs,
    folder,
    onReset: () => {
      generation++
      appliedFocus = undefined
      setQuery('')
      setKind('')
      setFolder('')
      setError('')
      setNotification(undefined)
      setBusy(false)
    },
  })
  const { settings, locations, inventory, loading, partialError, loadFailed, reading, providersFor, localRef, jobFor } = models
  const load = (_connection?: DinksterConnection) => models.load()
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
  const visible = createMemo(() => models.visible(kind(), query()))
  const rows = createMemo(() => models.rows(visible(), rowKindLabel))
  const resolve = (modelId: string, versionId: string) => models.resolve(visible(), modelId, versionId)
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
