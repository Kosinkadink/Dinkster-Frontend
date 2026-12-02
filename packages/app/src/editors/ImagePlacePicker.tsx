import { createEffect, createSignal, onCleanup, Show } from 'solid-js'
import Folder from 'lucide-solid/icons/folder'
import type { Json } from '@dinkster/core'
import type { DinksterConnection } from '@dinkster/client'
import { ProductPanelMessage } from '@dinkster/ui'
import { CollectionPanel } from '../CollectionPanel.js'
import { AssetBrowserNavigation } from '../asset-browser/AssetBrowserNavigation.js'
import { assetCollectionSource } from '../asset-browser/collection-adapter.js'
import { mountAssetSources } from '../asset-browser/mountAssetSource.js'
import { AssetEntryContent } from '../asset-browser/presentation.js'
import type { AssetSourceAdapter } from '../asset-browser/types.js'
import { ProductButton } from '../ProductControls.js'
import { ProductActionFooter } from '../ProductForm.js'
import { failureMessage } from '../request-failure.js'
import { useAppMessage } from '../locale.js'

export function ImagePlacePicker(props: {
  readonly connection: DinksterConnection
  readonly initial: Json | undefined
  readonly current: () => boolean
  readonly commit: (value: Json) => void
  readonly close: () => void
}) {
  const message = useAppMessage()
  const initial = typeof props.initial === 'string' ? /^mounts\/([^/]+)(?:\/(.*))?$/.exec(props.initial) : null
  const [sources, setSources] = createSignal<readonly AssetSourceAdapter[]>([])
  const [ready, setReady] = createSignal(false)
  const [place, setPlace] = createSignal<{ source: string; folder: string; count: number }>()
  const [error, setError] = createSignal<string>()
  let request: AbortController | undefined
  onCleanup(() => request?.abort())
  createEffect(() => {
    let live = true
    onCleanup(() => { live = false })
    void mountAssetSources(props.connection, 'media/image').then((value) => {
      if (live) {
        setSources(value)
        setReady(true)
      }
    }).catch((reason) => { if (live) setError(failureMessage(reason, message('assets.place.loadFailed'))) })
  })
  const navigate = (source: string, folder: string) => {
    request?.abort()
    const abort = new AbortController()
    request = abort
    setPlace(undefined)
    setError(undefined)
    if (!source.startsWith('mount:')) return
    void props.connection.listMountEntries(source.slice(6), {
      path: folder, kind: 'media/image', recursive: false, limit: 1, signal: abort.signal,
    }).then((page) => {
      if (!abort.signal.aborted && props.current() && page.total !== undefined) {
        setPlace({ source, folder, count: page.total })
      }
    }).catch((reason) => { if (!abort.signal.aborted) setError(failureMessage(reason, message('assets.place.countFailed'))) })
  }
  const collectionSources = () => sources().map((source) => assetCollectionSource(source, {
    fixedKind: 'media/image', assetUrl: (digest) => props.connection.assetUrl(digest),
  }))
  return <div class="widget-editor asset-editor widget-modal-editor">
    <Show when={error()}>{(message) => <ProductPanelMessage tone="error" message={message()} />}</Show>
    <div class="asset-editor-body" data-connected="false">
      <section class="asset-browser-section" aria-label={message('assets.place.label')}>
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
    <ProductActionFooter>
      <ProductButton onClick={props.close}>{message('choiceList.cancel')}</ProductButton>
      <ProductButton variant="primary" icon={Folder} disabled={!place() || place()!.count === 0} onClick={() => {
        const selected = place()
        if (selected && props.current()) props.commit(`mounts/${selected.source.slice(6)}${selected.folder ? `/${selected.folder}` : ''}`)
      }}>{message('assets.place.useAll', { count: place()?.count ?? 0 })}</ProductButton>
    </ProductActionFooter>
  </div>
}
