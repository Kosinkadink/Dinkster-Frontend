import { createEffect, createSignal, onCleanup, Show } from 'solid-js'
import Folder from 'lucide-solid/icons/folder'
import RotateCcw from 'lucide-solid/icons/rotate-ccw'
import type { Json } from '@dinkster/core'
import type { DinksterConnection } from '@dinkster/client'
import { ProductButton as SharedButton, ProductInlineProblem, ProductLoading, ProductPanelMessage } from '@dinkster/ui'
import { CollectionPanel } from '../CollectionPanel.js'
import { AssetBrowserNavigation } from '../asset-browser/AssetBrowserNavigation.js'
import { assetCollectionSource } from '../asset-browser/collection-adapter.js'
import { createAssetSourceDiscovery } from '../asset-browser/asset-source-discovery.js'
import { AssetEntryContent } from '../asset-browser/presentation.js'
import { ProductButton } from '../ProductControls.js'
import { ProductActionFooter } from '../ProductForm.js'
import { failureMessage } from '../request-failure.js'
import { useAppMessage } from '../locale.js'

type PlaceCountState =
  | { readonly kind: 'pending'; readonly source: string; readonly folder: string }
  | { readonly kind: 'ready'; readonly source: string; readonly folder: string; readonly count: number }
  | { readonly kind: 'error'; readonly source: string; readonly folder: string; readonly message: string }

export function ImagePlacePicker(props: {
  readonly connection: DinksterConnection
  readonly initial: Json | undefined
  readonly current: () => boolean
  readonly commit: (value: Json) => void
  readonly close: () => void
}) {
  const message = useAppMessage()
  const initial = typeof props.initial === 'string' ? /^mounts\/([^/]+)(?:\/(.*))?$/.exec(props.initial) : null
  const discovery = createAssetSourceDiscovery(() => props.connection, () => 'media/image')
  const sources = () => discovery.sources() ?? []
  const ready = () => discovery.sources() !== undefined
  const discoveryError = () => {
    const failure = discovery.page.error()
    return failure === undefined ? undefined : failureMessage(failure, message('assets.place.loadFailed'))
  }
  const [countState, setCountState] = createSignal<PlaceCountState>()
  let request: AbortController | undefined
  onCleanup(() => request?.abort())

  const navigate = (source: string, folder: string) => {
    request?.abort()
    const abort = new AbortController()
    request = abort
    if (!source.startsWith('mount:')) {
      setCountState(undefined)
      return
    }
    setCountState({ kind: 'pending', source, folder })
    void props.connection.listMountEntries(source.slice(6), {
      path: folder, kind: 'media/image', recursive: false, limit: 1, signal: abort.signal,
    }).then((page) => {
      if (!abort.signal.aborted && props.current() && page.total !== undefined) {
        setCountState({ kind: 'ready', source, folder, count: page.total })
      }
    }).catch((reason) => {
      if (!abort.signal.aborted) {
        setCountState({ kind: 'error', source, folder, message: failureMessage(reason, message('assets.place.countFailed')) })
      }
    })
  }

  const retryCount = () => {
    const state = countState()
    if (state !== undefined) navigate(state.source, state.folder)
  }

  const collectionSources = () => sources().map((source) => assetCollectionSource(source, {
    fixedKind: 'media/image', assetUrl: (digest) => props.connection.assetUrl(digest),
  }))

  const readyPlace = () => {
    const state = countState()
    return state?.kind === 'ready' ? state : undefined
  }
  const countError = () => {
    const state = countState()
    return state?.kind === 'error' ? state.message : undefined
  }
  const useButtonLabel = () => {
    const state = countState()
    if (state?.kind === 'ready') return message('assets.place.useAll', { count: state.count })
    if (state?.kind === 'error' || discoveryError() !== undefined) return message('assets.place.useAllUnknown')
    return message('assets.place.counting')
  }

  return <div class="widget-editor asset-editor widget-modal-editor image-place-picker">
    <div class="asset-editor-body" data-connected="false">
      <section class="asset-browser-section" aria-label={message('assets.place.label')}>
        <Show when={!ready() && discovery.page.pending()}><ProductLoading label={message('assets.state.loading.title')} /></Show>
        <Show when={!ready() && discoveryError() !== undefined ? discoveryError() : undefined}>{(failure) =>
          <ProductPanelMessage tone="error" message={failure()}
            action={<SharedButton density="panel" icon={RotateCcw} disabled={discovery.page.pending()} onClick={() => void discovery.load()}>{message('common.tryAgain')}</SharedButton>} />
        }</Show>
        <Show when={ready()}><CollectionPanel sources={collectionSources()}
          {...(initial === null || !collectionSources().some((source) => source.id === `mount:${initial[1]}`)
            ? {} : { initialSourceId: `mount:${initial[1]}`, initialFolder: initial[2] ?? '' })}
          recursive={false}
          variant="select" defaultMode="grid" searchPriority="primary"
          searchLabel={message('assets.place.search')} searchPlaceholder={message('assets.place.search')}
          navigation={(controls) => {
            createEffect(() => navigate(controls.selectedId(), controls.folder()))
            return <AssetBrowserNavigation sources={collectionSources()}
              selectedId={controls.selectedId()} select={controls.select} folder={controls.folder()}
              navigate={controls.navigate} mode={controls.mode()} setMode={controls.setMode}
              recursive={false} hideScope
              firstLoadFailed={controls.firstLoadFailed()} />
          }}
          entryContent={(entry) => <AssetEntryContent entry={entry()} />} /></Show>
      </section>
    </div>
    <ProductActionFooter status={<Show when={countError()}>{(failure) =>
      <ProductInlineProblem message={failure()} onRetry={retryCount} />
    }</Show>}>
      <ProductButton onClick={props.close}>{message('choiceList.cancel')}</ProductButton>
      <ProductButton variant="primary" icon={Folder} disabled={!readyPlace() || readyPlace()!.count === 0} onClick={() => {
        const selected = readyPlace()
        if (selected && props.current()) props.commit(`mounts/${selected.source.slice(6)}${selected.folder ? `/${selected.folder}` : ''}`)
      }}>{useButtonLabel()}</ProductButton>
    </ProductActionFooter>
  </div>
}
