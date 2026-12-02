import { createMemo, createSignal, Show } from 'solid-js'
import type { DinksterConnection } from '@dinkster/client'
import type { AssetRef } from '@dinkster/core'
import { ProductLoading, ProductModelList, ProductPanelMessage, type ProductModel } from '@dinkster/ui'
import { ProductEmptyState } from '../ProductSurfaces.js'
import { useAppMessage } from '../locale.js'
import { ASSET_FAMILY_ICONS } from '../asset-browser/asset-tiles.js'
import { AssetPlaceMenu, assetPlaceWord } from '../asset-browser/control-bar.js'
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
  const models = createModelInventory({ connection: () => props.connection, folder })
  const shown = createMemo(() => models.visible(props.kind, props.query()))
  const held = () => {
    const initial = props.initial
    return typeof initial === 'object' && initial !== null && 'digest' in initial ? String(initial.digest) : undefined
  }
  const rows = createMemo(() => models.rows(shown(), () => ''))
  const selected = createMemo(() => {
    const digest = held()
    if (digest === undefined) return []
    return rows().flatMap((row) => row.versions.flatMap((version) => {
      const found = models.resolve(shown(), row.id, version.id)
      return found !== undefined && models.localRef(found.model, found.variant)?.digest === digest ? [{ modelId: row.id, versionId: version.id }] : []
    }))
  })
  // One version: its size. Several: the version in use (or the first) and its
  // size, or how many are installed when one is not downloaded.
  const lines = createMemo((): readonly ProductModel[] => rows().map((row) => {
    if (row.versions.length === 1) return { ...row, versions: row.versions.map(({ precision: _precision, ...version }) => version) }
    const installed = row.versions.filter((version) => version.state === 'installed')
    const inUse = row.versions.find((version) => selected().some((item) => item.modelId === row.id && item.versionId === version.id)) ?? installed[0]
    return { ...row, facts: installed.length < row.versions.length || inUse === undefined ? '' : [inUse.name, inUse.size].filter(Boolean).join(', ') }
  }))
  const places = () => [{ id: '', label: message('assets.place.all') },
    ...models.locations().map((location) => ({ id: location.id, label: assetPlaceWord(message, location.id) }))]
  const failure = () => models.loadFailed() ?? models.partialError()
  return <div class="asset-models asset-quick-models" data-testid="asset-quick-models" aria-busy={models.loading()}>
    <div class="asset-control-row asset-quick-top">
      <AssetPlaceMenu wordOnly places={places()} allId="" selectedId={folder()} folder="" onFolder={() => {}} onSelect={setFolder} />
    </div>
    <Show when={failure()} keyed>{(error) => <ProductPanelMessage tone="error" message={error.message} />}</Show>
    <div class="asset-quick-model-rows">
      <Show when={!models.loading()} fallback={<ProductLoading label={message('library.models.loading')} />}>
        <Show when={lines().length > 0} fallback={<Show when={!models.loadFailed()}>
          <ProductEmptyState title={message(props.query() === '' ? 'library.models.empty' : 'library.models.noMatch')} />
        </Show>}>
          <ProductModelList label={message('assets.kind.models')} models={lines()} icon={ASSET_FAMILY_ICONS.model} factsLine check
            inlineDetails={false} selected={selected()} onChoose={(modelId, versionId) => {
              const found = models.resolve(shown(), modelId, versionId)
              props.onPick(found === undefined ? undefined : models.localRef(found.model, found.variant))
            }} />
        </Show>
      </Show>
    </div>
  </div>
}
