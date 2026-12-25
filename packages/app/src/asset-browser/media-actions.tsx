import { createEffect, createMemo, createSignal, onCleanup, Show } from 'solid-js'
import type { CollectionEntry } from '@dinkster/core'
import type { ProductMenuItem } from '@dinkster/ui'
import { assetView, useAsset, type AssetView } from '../asset-view.js'
import type { AssetsBody } from '../AssetsBody.js'
import { ExecutedImageViewer, openViewerTab, viewerFileDownload, type ViewerResults } from '../ExecutedImageViewer.js'
import { useAppMessage } from '../locale.js'
import { createPreviewMenu } from '../PreviewMenu.js'
import { activeProjectId } from '../projects.js'
import { assetItemOf } from './collection-adapter.js'
import { displayAssetRef, type CanonicalAssetRef } from './helpers.js'

export function createAssetMediaActions(props: Parameters<typeof AssetsBody>[0], project: string) {
  const message = useAppMessage()
  let selection: (() => Parameters<ReturnType<typeof createPreviewMenu>['trigger']>[2]) | undefined
  const menu = createPreviewMenu(undefined, () => selection?.() ?? {})
  const [viewer, setViewer] = createSignal<ViewerResults>()
  const lifetime = new AbortController()
  onCleanup(() => lifetime.abort())

  function actions(ref: CanonicalAssetRef, asset: AssetView) {
    const { backendId, baseUrl: backendUrl, backendLabel, fileFacts, connection, app } = props
    const { digest, name, mediaType, virtualPath } = ref
    const results: ViewerResults = {
      images: [{ key: JSON.stringify([project, backendId, backendUrl, digest]), asset, url: asset.url,
        digest, name, mediaType, virtualPath, size: ref.size, kind: 'asset', runtimeId: '', outputId: '', descriptorIndex: 0 }],
      backendUrl, videoFacts: fileFacts && (digest => fileFacts.videoPreview(digest)),
      provenance: { backendId, backendLabel: backendLabel ?? '', backendAvailable: true,
        showBackend: false, workflowName: undefined, nodeTitle: () => undefined },
    }
    const current = () => !lifetime.signal.aborted && asset.current() && project === activeProjectId() &&
      props.connection === connection && props.baseUrl === backendUrl
    return {
      video: mediaType.startsWith('video/') || mediaType === 'image/gif', audio: mediaType.startsWith('audio/'),
      inAssets: true, download: viewerFileDownload(results.images[0]!, name),
      open: () => { if (current()) setViewer(results) },
      tab: app && (() => { if (current()) openViewerTab(app.pages, results, 0) }),
      current,
    }
  }
  const forEntry = (entry: CollectionEntry, owner?: string, read = assetView) => {
    if (owner !== (props.baseUrl ?? '') || activeProjectId() !== project) return
    const item = assetItemOf(entry)
    const ref = item && displayAssetRef(item)
    if (!ref) return
    const viewable = /^(image|video|audio)\//.test(ref.mediaType)
    if (!viewable && !item?.trash?.restore && !item?.trash?.purge) return
    const asset = read(props.connection, ref.digest)
    return asset && { ...actions(ref, asset), trash: item?.trash, viewable }
  }
  const contextMenu = (entry: CollectionEntry, event: MouseEvent | KeyboardEvent, focus: HTMLElement, owner?: string) => {
    const target = forEntry(entry, owner)
    if (!target) return
    menu.trigger(event, focus, { ...(target.viewable ? target : { current: target.current }), destructive: management(target) })
  }
  const management = (item: NonNullable<ReturnType<typeof forEntry>>) => [
    ...(item.trash?.restore ? [{ label: message('trash.restore'), onSelect: item.trash.restore }] : []),
    ...(item.trash?.purge ? [{ label: message('trash.delete'), onSelect: item.trash.purge }] : []),
  ]
  const Heading = (p: { entry: CollectionEntry; destructive?: readonly ProductMenuItem[] }) => {
    const target = createMemo(() => forEntry(p.entry, props.baseUrl ?? '', useAsset))
    const media = () => target()?.viewable ? target() : undefined
    const destructive = () => target()?.trash ? management(target()!) : p.destructive
    createEffect(() => {
      const selected = media()
      selection = () => ({ ...selected, destructive: destructive() })
      onCleanup(() => { selection = undefined; menu.reset() })
    })
    return <Show when={media() || destructive()?.length}><menu.More /></Show>
  }
  const Surfaces = () => <>
    {menu.menu()}
    <Show when={viewer()} keyed>{results => {
      const signal = results.images[0]!.asset!.signal
      const close = () => setViewer()
      signal.addEventListener('abort', close, { once: true })
      onCleanup(() => signal.removeEventListener('abort', close))
      return <ExecutedImageViewer {...results} initialIndex={0} tabs={props.app?.pages} onRequestClose={close} />
    }}</Show>
  </>
  return { Heading, Surfaces, contextMenu, forEntry, menu }
}
