import { createEffect, createMemo, createSignal, onCleanup, Show } from 'solid-js'
import Folder from 'lucide-solid/icons/folder'
import type { CollectionSource, Json } from '@dinkster/core'
import type { DinksterConnection } from '@dinkster/client'
import { ProductInlineProblem, ProductLoading } from '@dinkster/ui'
import { CollectionPanel } from '../CollectionPanel.js'
import { AssetBrowserNavigation } from '../asset-browser/AssetBrowserNavigation.js'
import { assetCollectionSource } from '../asset-browser/collection-adapter.js'
import { createAssetSourceDiscovery } from '../asset-browser/asset-source-discovery.js'
import { assetPlaceLabel } from '../asset-browser/control-bar.js'
import { AssetEntryContent } from '../asset-browser/presentation.js'
import { ProductButton } from '../ProductControls.js'
import { ProductActionFooter } from '../ProductForm.js'
import { failureMessage, pageLoadFailure } from '../request-failure.js'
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
  const discoveryError = createMemo(() => {
    const failure = discovery.page.error()
    return failure === undefined ? undefined : pageLoadFailure(failure, message('assets.place.loadFailed'))
  })
  let discoveryWaiters: (() => void)[] = []
  let thrownDiscoveryError: unknown
  createEffect(() => {
    const settled = ready() || discoveryError() !== undefined || !discovery.page.pending()
    if (settled) {
      const waiters = discoveryWaiters
      discoveryWaiters = []
      for (const wake of waiters) wake()
    }
  })
  const waitForDiscovery = (signal?: AbortSignal): Promise<void> => new Promise<void>((resolve, reject) => {
    if (signal?.aborted) { reject(signal.reason); return }
    const wake = () => {
      signal?.removeEventListener('abort', onAbort)
      resolve()
    }
    const onAbort = () => {
      discoveryWaiters = discoveryWaiters.filter((entry) => entry !== wake)
      reject(signal!.reason)
    }
    signal?.addEventListener('abort', onAbort, { once: true })
    discoveryWaiters.push(wake)
  })
  const [countState, setCountState] = createSignal<PlaceCountState>()
  const [countPending, setCountPending] = createSignal(false)
  let request: AbortController | undefined
  let activePlaceKey = ''
  onCleanup(() => {
    request?.abort()
    const waiters = discoveryWaiters
    discoveryWaiters = []
    for (const wake of waiters) wake()
  })

  const navigate = (source: string, folder: string, force = false) => {
    if (!source.startsWith('mount:')) {
      request?.abort()
      activePlaceKey = ''
      setCountState(undefined)
      return
    }
    if (!ready()) {
      request?.abort()
      activePlaceKey = ''
      setCountState(discoveryError() !== undefined ? undefined : { kind: 'pending', source, folder })
      return
    }
    const key = `${source}\0${folder}`
    if (!force && key === activePlaceKey) return
    activePlaceKey = key
    request?.abort()
    const abort = new AbortController()
    request = abort
    setCountPending(true)
    if (!force) setCountState({ kind: 'pending', source, folder })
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
    }).finally(() => { if (!abort.signal.aborted) setCountPending(false) })
  }

  const retryCount = () => {
    const state = countState()
    if (state !== undefined) navigate(state.source, state.folder, true)
  }

  const collectionSources = createMemo((): readonly CollectionSource[] => {
    if (ready()) {
      return sources().map((source) => assetCollectionSource(source, {
        fixedKind: 'media/image', assetUrl: (digest) => props.connection.assetUrl(digest),
      }))
    }
    const placeholderId = initial !== null ? `mount:${initial[1]}` : 'pending-place'
    const placeholderLabel = initial !== null ? assetPlaceLabel(initial[1]!, message) : message('assets.place.loadingPlaces')
    return [{
      id: placeholderId,
      label: placeholderLabel,
      filters: [],
      page: async (pageRequest) => {
        const currentError = discoveryError()
        if (currentError !== undefined) {
          if (thrownDiscoveryError === currentError) {
            await discovery.load()
            const retriedError = discoveryError()
            if (retriedError !== undefined) {
              thrownDiscoveryError = retriedError
              throw retriedError
            }
          } else {
            thrownDiscoveryError = currentError
            throw currentError
          }
        }
        if (!ready()) {
          await waitForDiscovery(pageRequest.signal)
          const nextError = discoveryError()
          if (nextError !== undefined) {
            thrownDiscoveryError = nextError
            throw nextError
          }
        }
        return { items: [] }
      },
    }]
  })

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
        <CollectionPanel sources={collectionSources()}
          {...(initial === null || (ready() && !collectionSources().some((source) => source.id === `mount:${initial[1]}`))
            ? {} : { initialSourceId: `mount:${initial[1]}`, initialFolder: initial[2] ?? '' })}
          recursive={false}
          keepControlsOnError
          immediateLoading
          errorMessage={message('assets.place.loadFailed')}
          variant="select" defaultMode="grid" searchPriority="primary"
          searchLabel={message('assets.place.search')} searchPlaceholder={message('assets.place.search')}
          renderState={(state) => state.kind === 'loading'
            ? <ProductLoading label={message('assets.place.loadingImages')} />
            : undefined}
          navigation={(controls) => {
            createEffect(() => {
              ready()
              discoveryError()
              navigate(controls.selectedId(), controls.folder())
            })
            return <AssetBrowserNavigation sources={collectionSources()}
              selectedId={controls.selectedId()} select={controls.select} folder={controls.folder()}
              navigate={controls.navigate} mode={controls.mode()} setMode={controls.setMode}
              recursive={false} hideScope
              firstLoadFailed={false} />
          }}
          entryContent={(entry) => <AssetEntryContent entry={entry()} />} />
      </section>
    </div>
    <ProductActionFooter status={<Show when={countError()}>{(failure) =>
      <ProductInlineProblem message={failure()} retryPending={countPending()} onRetry={retryCount} />
    }</Show>}>
      <ProductButton onClick={props.close}>{message('choiceList.cancel')}</ProductButton>
      <ProductButton variant="primary" icon={Folder} disabled={!readyPlace() || readyPlace()!.count === 0} onClick={() => {
        const selected = readyPlace()
        if (selected && props.current()) props.commit(`mounts/${selected.source.slice(6)}${selected.folder ? `/${selected.folder}` : ''}`)
      }}>{useButtonLabel()}</ProductButton>
    </ProductActionFooter>
  </div>
}
