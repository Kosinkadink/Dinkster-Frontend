import { createMemo, createSignal, onCleanup, Show } from 'solid-js'
import { MediaMore } from '../MediaMore.js'
import type { CollectionEntry } from '@dinkster/core'
import { createActionFailure, type ProductMenuItem } from '@dinkster/ui'
import { assetView, useAsset, type AssetView } from '../asset-view.js'
import type { AssetsBody } from '../AssetsBody.js'
import { ExecutedImageViewer, openViewerTab, viewerFileDownload, type ViewerResults } from '../ExecutedImageViewer.js'
import { useAppMessage } from '../locale.js'
import { savePreview } from '../PreviewDownload.js'
import { MediaMenu, previewAction } from '../PreviewMenu.js'
import { activeProjectId } from '../projects.js'
import { assetItemOf } from './collection-adapter.js'
import { displayAssetRef, type CanonicalAssetRef } from './helpers.js'

export function createAssetMediaActions(props: Parameters<typeof AssetsBody>[0], project: string) {
  const message = useAppMessage()
  const failure = createActionFailure()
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
      download: viewerFileDownload(results.images[0]!, name),
      open: () => { if (current()) setViewer(results) },
      tab: app && (() => { if (current()) openViewerTab(app.pages, results, 0) }),
      current,
    }
  }
  const [menu, setMenu] = createSignal<NonNullable<ReturnType<typeof forEntry>> & { x: number; y: number; focus: HTMLElement }>()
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
    event.preventDefault()
    event.stopPropagation()
    const box = focus.getBoundingClientRect()
    const pointer = event instanceof MouseEvent && event.type === 'contextmenu'
    setMenu({ ...target, focus, x: pointer ? event.clientX : box.left + box.width / 2,
      y: pointer ? event.clientY : box.bottom })
  }
  const Heading = (p: { entry: CollectionEntry; destructive?: readonly ProductMenuItem[] }) => {
    const target = createMemo(() => forEntry(p.entry, props.baseUrl ?? '', useAsset))
    const media = () => target()?.viewable ? target() : undefined
    const destructive = createMemo((): readonly ProductMenuItem[] | undefined => {
      const item = target()
      if (!item?.trash) return p.destructive
      return [
        ...(item.trash.restore ? [{ label: message('trash.restore'), onSelect: () => { if (item.current()) item.trash?.restore?.() } }] : []),
        ...(item.trash.purge ? [{ label: message('trash.delete'), intent: 'remove' as const, onSelect: () => { if (item.current()) item.trash?.purge?.() } }] : []),
      ]
    })
    return <MediaMore open={media()?.open} tab={media()?.tab} download={media()?.download} destructive={destructive()} />
  }
  const Surfaces = () => <>
    <failure.Notice />
    <Show when={menu()} keyed>{target => <MediaMenu target={target} close={() => setMenu()} rows={[
      ...(target.viewable ? [previewAction('open', message('common.open')),
        ...(target.tab ? [previewAction('tab', message('settingsDialog.openAsTab'))] : []),
        previewAction('download', message('viewer.download'))] : []),
      ...(target.trash?.restore ? [previewAction('restore', message('trash.restore'))] : []),
      ...(target.trash?.purge ? [previewAction('purge', message('trash.delete'))] : []),
    ]} invoke={id => {
      if (!target.current()) return
      if (id === 'restore') target.trash?.restore?.()
      if (id === 'purge') target.trash?.purge?.()
      if (id === 'open') target.open()
      if (id === 'tab') target.tab?.()
      if (id === 'download') void savePreview(target.download, lifetime.signal).catch(() => {
        if (target.current()) failure.show(target.focus, message('request.downloadFailed'))
      })
    }} />}</Show>
    <Show when={viewer()} keyed>{results => {
      const signal = results.images[0]!.asset!.signal
      const close = () => setViewer()
      signal.addEventListener('abort', close, { once: true })
      onCleanup(() => signal.removeEventListener('abort', close))
      return <ExecutedImageViewer {...results} initialIndex={0} tabs={props.app?.pages} onRequestClose={close} />
    }}</Show>
  </>
  return { Heading, Surfaces, contextMenu, forEntry }
}
