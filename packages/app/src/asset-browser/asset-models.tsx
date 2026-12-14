/**
 * The Assets panel with the kind Models chosen: the models of every model
 * folder as rows of text, with the model types above them in place of
 * folders. Pressing a type narrows the list; a model with several versions
 * opens to them; a model with one version opens to its file and folder.
 * A row's menu hides the model in this project or copies its details;
 * "Show hidden" lists the hidden ones again, each with a menu that shows it.
 */

import { createEffect, createMemo, createSignal, createUniqueId, Show, type JSX } from 'solid-js'
import type { DinksterConnection, ModelDownloadJob } from '@dinkster/client'
import { formatNumber, type ReadonlySignal } from '@dinkster/core'
import { copyText, ProductButton, ProductErrorBanner, ProductLoading, ProductModelList, ProductPanelMessage, ProductProgress, ProductSearchInput, ProductToast, type ProductModel, type ProductToastNotification, ProductScrollbar } from '@dinkster/ui'
import Folder from 'lucide-solid/icons/folder'
import RotateCw from 'lucide-solid/icons/rotate-cw'
import { ProductEmptyState } from '../ProductSurfaces.js'
import { useAppMessage, useModelKindLabel } from '../locale.js'
import { ASSET_FAMILY_ICONS } from './asset-tiles.js'
import { AssetFolderRows, AssetOptionsMenu, AssetPlaceMenu, type AssetSort } from './control-bar.js'
import { createModelInventory } from './model-inventory.js'
import { assetAgeLabel } from './presentation.js'
import { ProductRetryButton } from '@dinkster/ui'
import Undo2 from 'lucide-solid/icons/undo-2'

/** Hidden models are listed by these ids, apart from the models on disk. */
const HIDDEN_PREFIX = 'hidden:'

export function AssetModels(props: {
  readonly connection: DinksterConnection
  /** The row of asset kinds, drawn above the folder filter. */
  readonly kinds: JSX.Element
  readonly onOpenStorage?: (() => void) | undefined
  readonly onAddModelFolder?: (() => void) | undefined
  readonly downloadJobs?: ReadonlySignal<readonly ModelDownloadJob[]> | undefined
  /** Starts a failed or cancelled download again. */
  readonly onDownload?: ((job: ModelDownloadJob) => void) | undefined
  /** Opens one model folder or the project's hidden models. */
  readonly focus?: { readonly modelLocationId?: string; readonly showHidden?: boolean } | undefined
}) {
  const message = useAppMessage()
  const typeLabel = useModelKindLabel()
  const rowTypeLabel = useModelKindLabel('singular')
  const resultsId = createUniqueId()
  const [query, setQuery] = createSignal('')
  const [type, setType] = createSignal('')
  const [folder, setFolder] = createSignal('')
  const [sort, setSort] = createSignal<AssetSort>('name')
  const [showHidden, setShowHidden] = createSignal(false)
  const [busy, setBusy] = createSignal(false)
  const [error, setError] = createSignal(false)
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
      setQuery(''); setType(''); setFolder(''); setError(false); setBusy(false); setNotification(undefined)
    },
  })
  createEffect(() => {
    const focus = props.focus
    if (!models.settings() || focus === undefined || focus === appliedFocus) return
    appliedFocus = focus
    setQuery('')
    setType('')
    setShowHidden(focus.showHidden === true)
    setFolder(models.locations().find((location) => location.id === focus.modelLocationId)?.id ?? '')
  })
  const matching = createMemo(() => models.visible('', query()))
  const hidden = createMemo(() => {
    if (!showHidden()) return []
    const search = query().trim().toLocaleLowerCase()
    return (models.settings()?.hiddenModels ?? []).filter((model) => model.identities.length > 0
      && (search === '' || model.name.toLocaleLowerCase().includes(search)))
  })
  const types = createMemo(() => {
    const counts = new Map<string, number>()
    for (const model of [...matching(), ...hidden()]) counts.set(model.kind, (counts.get(model.kind) ?? 0) + 1)
    return [...counts].map(([kind, count]) => ({ id: kind, label: typeLabel(kind), count: formatNumber(count) }))
      .sort((left, right) => left.label.localeCompare(right.label))
  })
  // Matching models arrive by name; newest and path reorder them.
  const sorted = createMemo(() => {
    const shown = type() === '' ? matching() : matching().filter((model) => model.kind === type())
    if (sort() === 'name') return shown
    const keyed = shown.map((model) => ({ model, newest: models.newestAt(model), file: models.firstFile(model) }))
    keyed.sort(sort() === 'newest' ? (left, right) => right.newest - left.newest : (left, right) => left.file.localeCompare(right.file))
    return keyed.map((entry) => entry.model)
  })
  const hiddenRows = createMemo((): readonly ProductModel[] => hidden().filter((model) => type() === '' || model.kind === type())
    .sort((left, right) => left.name.localeCompare(right.name))
    .map((model) => ({ id: `${HIDDEN_PREFIX}${model.identities[0]}`, name: model.name, kind: rowTypeLabel(model.kind),
      versions: [{ id: model.identities[0]!, name: model.name, state: 'installed', message: message('assets.models.hiddenFact') }] })))
  const rows = createMemo(() => [...models.rows(sorted(), rowTypeLabel, { age: assetAgeLabel }), ...hiddenRows()])
  const places = () => [{ id: '', label: message('assets.models.all') },
    ...models.locations().map((location) => ({ id: location.id, label: location.id }))]
  const failure = () => models.loadFailed() ?? models.partialError()
  const emptyTitle = () => {
    if (query() !== '' || type() !== '') return message('library.models.noMatch')
    const count = models.settings()?.hiddenModels.filter((model) => model.identities.length > 0).length ?? 0
    if (!showHidden() && folder() === '' && count > 0) {
      return message(count === 1 ? 'modelVisibility.noneShownOne' : 'modelVisibility.noneShown', { count })
    }
    return message(models.locations().length === 0 ? 'library.models.empty' : 'assets.picker.empty.model')
  }

  /** Runs one change of what this project hides, then reads the models again. */
  const change = async (work: (connection: DinksterConnection) => Promise<void>): Promise<boolean> => {
    if (busy()) return false
    const owner = generation
    const connection = props.connection
    setBusy(true)
    setError(false)
    try {
      await work(connection)
      if (owner === generation) await models.load()
      return owner === generation
    } catch {
      if (owner === generation) setError(true)
      return false
    } finally {
      if (owner === generation) setBusy(false)
    }
  }
  /** The installed versions a menu acts on: the one given, or every version of the model. */
  const chosen = (modelId: string, versionId: string | undefined) => {
    const model = models.model(sorted(), modelId)
    const variants = model?.variants.filter((variant) => versionId === undefined || models.versionId(variant) === versionId) ?? []
    return model ? { model, variants } : undefined
  }
  const hide = async (modelId: string, versionId: string | undefined) => {
    const selected = chosen(modelId, versionId)
    if (!selected) return
    const assets = selected.variants.flatMap((variant) => models.localRef(selected.model, variant) ?? [])
    if (assets.length === 0) return
    const show = () => change(async (connection) => { for (const asset of assets) await connection.unhideModel(asset.digest) })
    if (await change(async (connection) => { for (const asset of assets) await connection.hideModel(asset, selected.model.kind) })) {
      setNotification({ message: message('modelVisibility.hidden', { name: selected.model.displayName }),
        action: { label: message('modelVisibility.undo'), icon: Undo2, onSelect: () => { void show() } } })
    }
  }
  const copyDetails = (modelId: string, versionId: string | undefined) => {
    const selected = chosen(modelId, versionId)
    if (!selected) return
    return copyText(selected.variants.map((variant) => [
      `${message('assets.fact.name')}: ${selected.model.displayName}`,
      `${message('library.models.file')}: ${models.filePaths(selected.model, variant).join(', ') || message('assets.logicalModel.notDownloaded')}`,
      `${message('library.models.folder')}: ${models.providersFor(variant).map((location) => location.id).join(', ')}`,
      `${message('assets.fact.digest')}: ${variant.digest ?? ''}`,
    ].join('\n')).join('\n\n'))
  }
  const menu = (modelId: string, versionId: string | undefined) => modelId.startsWith(HIDDEN_PREFIX)
    ? [{ label: message('modelVisibility.show'), disabled: busy(), onSelect: () => {
        void change((connection) => connection.unhideModel(modelId.slice(HIDDEN_PREFIX.length)).then(() => undefined))
      } }]
    : [
        ...(chosen(modelId, versionId)?.variants.some((variant) => models.localRef(chosen(modelId, versionId)!.model, variant) !== undefined)
          ? [{ label: message('modelVisibility.hide'), disabled: busy(), onSelect: () => { void hide(modelId, versionId) } }] : []),
        { label: message('library.detail.copy'), copy: true, onSelect: () => copyDetails(modelId, versionId) },
      ]
  const download = (modelId: string, versionId: string) => {
    const selected = models.resolve(sorted(), modelId, versionId)
    const job = selected && models.jobFor(selected.model, selected.variant)
    if (job && (job.status === 'failed' || job.status === 'cancelled')) props.onDownload?.(job)
  }

  return <div class="collection-panel asset-models" data-search-priority="primary" data-detail-placement="inline" data-testid="asset-models"
    aria-busy={models.loading() || busy()}>
    <div class="collection-toolbar">
      <span class="collection-search-field">
        <ProductSearchInput value={query()} placeholder={message('assets.models.search')} aria-label={message('assets.models.search')}
          clearLabel={`Clear ${message('assets.models.search').toLocaleLowerCase()}`} density="panel" data-testid="asset-models-search"
          role="combobox" aria-autocomplete="list" aria-expanded="true" aria-haspopup="listbox"
          aria-controls={resultsId} aria-busy={models.loading()} autocomplete="off"
          onInput={(event) => setQuery(event.currentTarget.value)} />
      </span>
      <AssetOptionsMenu sort={sort()} onSort={setSort} more={[
        { label: message('assets.models.showHidden'), checked: showHidden(), onSelect: () => setShowHidden(!showHidden()) },
        { label: message('assets.models.refresh'), icon: RotateCw, disabled: models.loading(), onSelect: () => { void models.load() } },
      ]} />
    </div>
    {props.kinds}
    <div class="asset-control-row">
      <AssetPlaceMenu places={places()} allId="" allIcon={ASSET_FAMILY_ICONS.model} selectedId={folder()}
        folder={type() === '' ? '' : typeLabel(type())} onFolder={() => setType('')} onStorage={props.onOpenStorage}
        onSelect={(id) => { setType(''); setFolder(id) }} />
    </div>
    <Show when={type() === ''}>
      <AssetFolderRows rows={types()} icon={ASSET_FAMILY_ICONS.model} label={message('assets.models.types')}
        scope={JSON.stringify([folder(), query()])} onOpen={setType} />
    </Show>
    <Show when={error()}><ProductErrorBanner onDismiss={() => setError(false)}>{message('modelVisibility.error')}</ProductErrorBanner></Show>
    <div class="collection-content asset-model-rows" id={resultsId}>
      <Show when={!models.loading() || failure()} fallback={<Show when={models.page.loading()}><ProductLoading label={message('library.models.loading')} /></Show>}>
        <Show when={rows().length > 0} fallback={
          <Show when={failure()} keyed fallback={<Show when={!models.reading()}>
            <Show when={models.locations().length === 0 && props.onAddModelFolder} fallback={
              <ProductEmptyState title={emptyTitle()} />
            }>{(add) => <ProductEmptyState title={message('library.models.empty')}
              action={<ProductButton density="panel" icon={Folder} onClick={() => add()()}>{message('library.models.addFolder')}</ProductButton>} />}</Show>
          </Show>}>
            {(err) => <ProductPanelMessage tone="error" message={err.message}
              action={err.retryable ? <ProductRetryButton pending={models.page.pending()} onClick={() => models.load()} /> : undefined} />}
          </Show>
        }>
          <ProductModelList label={message('assets.kind.models')} models={rows()} icon={ASSET_FAMILY_ICONS.model} factsLine
            menu={menu} {...(props.onDownload ? { onDownload: download } : {})} />
        </Show>
      </Show>
      <Show when={models.reading()}>{(progress) => <div class="asset-scan-progress" role="status">
        <span>{message('library.models.reading')}{progress().waitingForRun
          ? `: ${message('library.models.waitingForRun')}`
          : progress().filesTotal > 0 ? `: ${message('library.models.readCount', { done: progress().filesDone, total: progress().filesTotal })}` : ''}</span>
        <ProductProgress label={message('library.models.reading')} value={progress().bytesTotal > 0 ? progress().bytesDone / progress().bytesTotal : undefined} />
      </div>}</Show>
      <Show when={rows().length > 0 ? failure() : undefined} keyed>{(err) => <ProductPanelMessage tone="error" message={err.message}
        action={err.retryable ? <ProductRetryButton pending={models.page.pending()} onClick={() => models.load()} /> : undefined} />}</Show>
    </div>
    <ProductScrollbar />
    <ProductToast notification={notification()} onDismiss={() => setNotification(undefined)} />
  </div>
}
