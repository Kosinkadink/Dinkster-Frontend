import { createMemo, createSignal, onCleanup, Show } from 'solid-js'
import Download from 'lucide-solid/icons/download'
import Maximize2 from 'lucide-solid/icons/maximize-2'
import type { CollectionEntry } from '@dinkster/core'
import { createActionFailure, ProductIconButton } from '@dinkster/ui'
import { assetView, useAsset, type AssetView } from '../asset-view.js'
import type { AssetsBody } from '../AssetsBody.js'
import { ExecutedImageViewer, openViewerTab, viewerFileDownload, type ViewerResults } from '../ExecutedImageViewer.js'
import { useAppMessage } from '../locale.js'
import { PreviewDownload, savePreview } from '../PreviewDownload.js'
import { MediaMenu, previewAction } from '../PreviewMenu.js'
import { activeProjectId } from '../projects.js'
import { draggableMediaAsset } from './drag.js'
import type { CanonicalAssetRef } from './helpers.js'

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
        digest, name, mediaType, virtualPath, kind: 'asset', runtimeId: '', outputId: '', descriptorIndex: 0 }],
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
  const [menu, setMenu] = createSignal<ReturnType<typeof actions> & { x: number; y: number; focus: HTMLElement }>()
  const forEntry = (entry: CollectionEntry, owner?: string) => {
    if (owner !== (props.baseUrl ?? '') || activeProjectId() !== project) return
    const ref = draggableMediaAsset(entry)
    const asset = ref && assetView(props.connection, ref.digest)
    return ref && asset && actions(ref, asset)
  }
  const contextMenu = (entry: CollectionEntry, event: MouseEvent | KeyboardEvent, focus: HTMLElement, owner?: string) => {
    const target = forEntry(entry, owner)
    if (!target) return
    event.preventDefault()
    event.stopPropagation()
    const box = focus.getBoundingClientRect()
    setMenu({ ...target, focus, x: event instanceof MouseEvent ? event.clientX : box.left + box.width / 2,
      y: event instanceof MouseEvent ? event.clientY : box.top + box.height / 2 })
  }
  const Heading = (p: { entry: CollectionEntry }) => {
    const video = createMemo(() => {
      const ref = draggableMediaAsset(p.entry)
      if (!ref?.mediaType.startsWith('video/')) return
      const asset = useAsset(props.connection, ref.digest)
      return asset && actions(ref, asset)
    })
    return <Show when={video()}>{item => <span class="asset-selection-video-actions">
      <PreviewDownload download={item().download} label={message('viewer.download')} icon={Download} />
      <ProductIconButton fill="outline" icon={Maximize2} label={message('mediaPlayer.openVideo')} onClick={() => item().open()} />
    </span>}</Show>
  }
  const Surfaces = () => <>
    <failure.Notice />
    <Show when={menu()} keyed>{target => <MediaMenu target={target} close={() => setMenu()} rows={[
      previewAction('open', message('common.open')),
      ...(target.tab ? [previewAction('tab', message('settingsDialog.openAsTab'))] : []),
      previewAction('download', message('viewer.download')),
    ]} invoke={id => {
      if (!target.current()) return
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
