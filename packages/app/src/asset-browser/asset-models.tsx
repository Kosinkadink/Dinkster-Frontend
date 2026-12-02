/**
 * The Assets panel with the kind Models chosen: the models of every model
 * folder as rows of text, with the model types above them in place of
 * folders. Pressing a type narrows the list; a model with several versions
 * opens to them; a model with one version opens to its file and folder.
 */

import { createMemo, createSignal, createUniqueId, Show, type JSX } from 'solid-js'
import type { DinksterConnection } from '@dinkster/client'
import { formatNumber } from '@dinkster/core'
import { ProductLoading, ProductModelList, ProductPanelMessage, ProductProgress, ProductButton } from '@dinkster/ui'
import RotateCw from 'lucide-solid/icons/rotate-cw'
import { SearchInput } from '../SearchSurface.js'
import { ProductEmptyState } from '../ProductSurfaces.js'
import { useAppMessage, useModelKindLabel } from '../locale.js'
import { ASSET_FAMILY_ICONS } from './asset-tiles.js'
import { AssetFolderRows, AssetOptionsMenu, AssetPlaceMenu, type AssetSort } from './control-bar.js'
import { createModelInventory } from './model-inventory.js'
import { assetAgeLabel } from './presentation.js'
import RotateCcw from 'lucide-solid/icons/rotate-ccw'

export function AssetModels(props: {
  readonly connection: DinksterConnection
  /** The row of kinds, drawn under the place as on every kind. */
  readonly kinds: JSX.Element
  readonly onOpenStorage?: (() => void) | undefined
}) {
  const message = useAppMessage()
  const typeLabel = useModelKindLabel()
  const rowTypeLabel = useModelKindLabel('singular')
  const resultsId = createUniqueId()
  const [query, setQuery] = createSignal('')
  const [type, setType] = createSignal('')
  const [folder, setFolder] = createSignal('')
  const [sort, setSort] = createSignal<AssetSort>('name')
  const models = createModelInventory({
    connection: () => props.connection,
    folder,
    onReset: () => { setQuery(''); setType(''); setFolder('') },
  })
  const matching = createMemo(() => models.visible('', query()))
  const types = createMemo(() => {
    const counts = new Map<string, number>()
    for (const model of matching()) counts.set(model.kind, (counts.get(model.kind) ?? 0) + 1)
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
  const rows = createMemo(() => models.rows(sorted(), rowTypeLabel, { age: assetAgeLabel, panel: true }))
  const places = () => [{ id: '', label: message('assets.models.all') },
    ...models.locations().map((location) => ({ id: location.id, label: location.id }))]
  const failure = () => models.loadFailed() ?? models.partialError()

  return <div class="collection-panel asset-models" data-search-priority="primary" data-detail-placement="inline" data-testid="asset-models"
    aria-busy={models.loading()}>
    <div class="collection-toolbar">
      <span class="collection-search-field">
        <SearchInput value={query()} placeholder={message('assets.models.search')} ariaLabel={message('assets.models.search')}
          controls={resultsId} describedBy="" busy={models.loading()} variant="toolbar" testId="asset-models-search"
          onClear={() => setQuery('')} onInput={(event) => setQuery(event.currentTarget.value)} onKeyDown={() => {}} />
      </span>
      <AssetOptionsMenu sort={sort()} onSort={setSort} more={[
        { label: message('assets.models.refresh'), icon: RotateCw, disabled: models.loading(), onSelect: () => { void models.load() } },
      ]} />
    </div>
    <div class="asset-control-row">
      <AssetPlaceMenu places={places()} allId="" allIcon={ASSET_FAMILY_ICONS.model} selectedId={folder()}
        folder={type() === '' ? '' : typeLabel(type())} onFolder={() => setType('')} onStorage={props.onOpenStorage}
        onSelect={(id) => { setType(''); setFolder(id) }} />
    </div>
    {props.kinds}
    <Show when={type() === ''}>
      <AssetFolderRows rows={types()} icon={ASSET_FAMILY_ICONS.model} label={message('assets.models.types')}
        more={(count) => message('assets.models.moreTypes', { count })} scope={JSON.stringify([folder(), query()])} onOpen={setType} />
    </Show>
    <Show when={models.reading()}>{(progress) => <div class="asset-scan-progress" role="status">
      <span>{message('library.models.reading')}</span>
      <ProductProgress label={message('library.models.reading')} value={progress().bytesTotal > 0 ? progress().bytesDone / progress().bytesTotal : undefined} />
    </div>}</Show>
    <Show when={failure()} keyed>{(error) => <ProductPanelMessage tone="error" message={error.message}
      action={error.retryable ? <ProductButton density="panel" icon={RotateCcw} onClick={() => { void models.load() }}>{message('common.tryAgain')}</ProductButton> : undefined} />}</Show>
    <div class="collection-content asset-model-rows" id={resultsId}>
      <Show when={!models.loading()} fallback={<ProductLoading label={message('library.models.loading')} />}>
        <Show when={rows().length > 0} fallback={<Show when={!models.loadFailed() && !models.reading()}>
          <ProductEmptyState title={message(query() === '' && type() === '' ? 'library.models.empty' : 'library.models.noMatch')} />
        </Show>}>
          <ProductModelList label={message('assets.kind.models')} models={rows()} icon={ASSET_FAMILY_ICONS.model} factsLine />
        </Show>
      </Show>
    </div>
  </div>
}
