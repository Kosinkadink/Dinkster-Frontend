import { createMemo, createSignal, Show } from 'solid-js'
import type { DinksterConnection } from '@dinkster/client'
import type { AssetRef } from '@dinkster/core'
import { ProductButton, ProductLoading, ProductModelList, ProductPanelMessage, type ProductModel, ProductScrollbar } from '@dinkster/ui'
import RotateCcw from 'lucide-solid/icons/rotate-ccw'
import { ProductEmptyState } from '../ProductSurfaces.js'
import { useAppMessage } from '../locale.js'
import { ASSET_FAMILY_ICONS } from '../asset-browser/asset-tiles.js'
import { AssetPlaceMenu, assetPlaceLabel } from '../asset-browser/control-bar.js'
import { createModelInventory } from '../asset-browser/model-inventory.js'

/**
 * The list on a model field: every model of the type the field takes, from
 * every model folder, as rows of text. The type is not repeated on the rows;
 * "All" narrows to one model folder and the typed name narrows by name.
 */
export function AssetQuickModels(props: {
  readonly connection: DinksterConnection
  /** The model type the field takes, such as model/checkpoint. */
  readonly kind: string
  readonly query: () => string
  /** The model the field holds now. */
  readonly initial: unknown
  readonly onPick: (ref: AssetRef | undefined) => void
}) {
  const message = useAppMessage()
  const [folder, setFolder] = createSignal('')
  const models = createModelInventory({ connection: () => props.connection, folder, kind: () => props.kind })
  const shown = createMemo(() => models.visible(props.kind, props.query()))
  const held = () => {
    const initial = props.initial
    return typeof initial === 'object' && initial !== null && 'digest' in initial ? String(initial.digest) : undefined
  }
  const rows = createMemo(() => models.rows(shown(), () => ''))
  const selected = createMemo(() => {
    const digest = held()
    if (digest === undefined) return []
    return shown().flatMap((model) => {
      const modelId = JSON.stringify([model.kind, model.logicalId])
      return model.variants.flatMap((variant) =>
        models.localRef(model, variant)?.digest === digest
          ? [{ modelId, versionId: models.versionId(variant) }]
          : [],
      )
    })
  })
  const selectedSet = createMemo(() => new Set(selected().map((item) => `${item.modelId}\0${item.versionId}`)))
  // A model with one version says only its size, not its precision. A model
  // with several says which version is in use and its size, only when one is.
  const lines = createMemo((): readonly ProductModel[] => {
    const picked = selectedSet()
    return rows().map((row) => {
      if (row.versions.length === 1) return { ...row, versions: row.versions.map(({ precision: _precision, ...version }) => version) }
      const inUse = row.versions.find((version) => picked.has(`${row.id}\0${version.id}`))
      return inUse === undefined ? row : { ...row, facts: [inUse.name, inUse.size].filter(Boolean).join(', ') }
    })
  })
  const places = () => [{ id: '', label: message('assets.place.all') },
    ...models.locations().map((location) => ({ id: location.id, label: assetPlaceLabel(location.id, message) }))]
  const failure = () => models.loadFailed() ?? models.partialError()
  return <div class="asset-models asset-quick-models" data-testid="asset-quick-models" aria-busy={models.loading()}>
    <div class="asset-control-row asset-quick-top">
      <AssetPlaceMenu placeIcon={false} places={places()} allId="" selectedId={folder()} folder="" onFolder={() => {}} onSelect={setFolder} />
    </div>
    <div class="asset-quick-model-rows">
      <Show when={!models.loading()} fallback={<Show when={models.page.loading()}><ProductLoading label={message('library.models.loading')} /></Show>}>
        <Show when={lines().length > 0} fallback={
          <Show when={failure()} keyed fallback={
            <ProductEmptyState title={message(props.query() === '' ? 'library.models.empty' : 'library.models.noMatch')} />
          }>
            {(error) => <ProductPanelMessage tone="error" message={error.message}
              action={error.retryable ? <ProductButton density="panel" icon={RotateCcw} onClick={() => { void models.load() }}>{message('common.tryAgain')}</ProductButton> : undefined} />}
          </Show>
        }>
          <ProductModelList label={message('assets.kind.models')} models={lines()} icon={ASSET_FAMILY_ICONS.model} factsLine hideKind checkSelected
            inlineDetails={false} selected={selected()} onChoose={(modelId, versionId) => {
              const found = models.resolve(shown(), modelId, versionId)
              props.onPick(found === undefined ? undefined : models.localRef(found.model, found.variant))
            }} />
        </Show>
      </Show>
      <Show when={lines().length > 0 ? failure() : undefined} keyed>{(error) => <ProductPanelMessage tone="error" message={error.message}
        action={error.retryable ? <ProductButton density="panel" icon={RotateCcw} onClick={() => { void models.load() }}>{message('common.tryAgain')}</ProductButton> : undefined} />}</Show>
    </div>
    <ProductScrollbar />
  </div>
}
