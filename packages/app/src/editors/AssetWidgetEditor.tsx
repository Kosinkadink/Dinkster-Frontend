import { batch, createEffect, createMemo, createSignal as createSolidSignal, createUniqueId, For, on, onCleanup, Show, untrack, type Component } from 'solid-js'
import { activeLocale, assetMultiSelect, formatByteSize, type CollectionEntry, type CollectionSource, type Json, type JsonObject, type ReadonlySignal } from '@dinkster/core'
import { ProductFullPath, ProductImage, ProductInlineProblem, ProductLoading, ProductModelList, ProductPanelMessage, ProductPath, ProductProgress, ProductSearchInput, ProductSelect, ProductButton as SharedButton, type ProductModel, ProductScrollbar } from '@dinkster/ui'
import type { AssetUploadDestination, ModelDownloadJob } from '@dinkster/client'
import { assetRenditionUrl, uploadAdmission } from '@dinkster/client'
import { useAsset, type AssetView } from '../asset-view.js'
import { AppFailureError, failureMessage, pageLoadFailure } from '../request-failure.js'
import { useSignal } from '../solid-adapter.js'
import Check from 'lucide-solid/icons/check'
import Eraser from 'lucide-solid/icons/eraser'
import ArrowLeft from 'lucide-solid/icons/arrow-left'
import Folder from 'lucide-solid/icons/folder'
import LayoutGrid from 'lucide-solid/icons/layout-grid'
import Mic from 'lucide-solid/icons/mic'
import RotateCcw from 'lucide-solid/icons/rotate-ccw'
import { ProductRetryButton } from '@dinkster/ui'
import RotateCw from 'lucide-solid/icons/rotate-cw'
import Upload from 'lucide-solid/icons/upload'
import X from 'lucide-solid/icons/x'
import { assetCollectionSource, assetEntryOf, assetEntryPickable, assetItemOf } from '../asset-browser/collection-adapter.js'
import { assetSourcesStatus, committableAssetRef, mediaKindForAccept, pickerScope, VIEW_PREFERENCE_KEY } from '../asset-browser/helpers.js'
import { importAssetFile } from '../asset-browser/import-file.js'
import { pickerAccept, transportCandidate } from '../file-drop.js'
import { mountAssetSource, normalizeMountEntry } from '../asset-browser/mountAssetSource.js'
import { createAssetSourceDiscovery, createDiscoveryWaiter } from '../asset-browser/asset-source-discovery.js'
import type { LogicalModel, LogicalModelVariant } from '../asset-browser/logical-model.js'
import type { LogicalModelPickDetail } from '../asset-browser/logical-model-collection-source.js'
import { assetAgeLabel } from '../asset-browser/presentation.js'
import { ASSET_FAMILY_ICONS, AssetCard, AssetRow } from '../asset-browser/asset-tiles.js'
import { AssetOptionsMenu, AssetViewSwitch, assetPlaceLabel, type AssetSort } from '../asset-browser/control-bar.js'
import { createModelInventory } from '../asset-browser/model-inventory.js'
import { PreviewDownload } from '../PreviewDownload.js'
import { VideoPreview } from '../VideoPreview.js'
import { VideoPlaybackMemory, fileVideoInspection, originalVideoPreview, type VideoNodePreview, type VideoPlaybackState } from '../video-preview.js'
import { createAssetAudioPreferences, type MediaAudioPreferences } from '../media-audio-preferences.js'
import { AudioRecorder } from '../AudioRecorder.js'
import { AudioTransport } from '../AudioTransport.js'
import { ProductActionFooter, ProductNotice } from '../ProductForm.js'
import { ProductButton, ProductFileInput } from '../ProductControls.js'
import { ProductEmptyState } from '../ProductSurfaces.js'
import type { AssetBrowserItem } from '../asset-browser/types.js'
import { CollectionPanel, type CollectionPanelState } from '../CollectionPanel.js'
import type { CollectionViewMode } from '../collections.js'
import { assetGuessCandidateToRef } from '../dialog-requests.js'
import { WidgetEditorController, type WidgetEditorImplementationProps, type WidgetEditorProps } from '../WidgetEditorController.js'
import { AssetSelectionEditor } from './AssetSelectionEditor.js'
import { ImagePlacePicker } from './ImagePlacePicker.js'
import { activeProjectId } from '../projects.js'
import { ProductModalSurface as ModalSurface } from '@dinkster/ui'
import { useAppMessage, useModelKindLabel } from '../locale.js'
import { tabDocumentUnchanged } from '../widget-editor-anchor.js'
import { AssetQuickList, assetQuickListAllowed, assetSelectionHoldsFile, type AssetQuickListProps } from './AssetQuickList.js'
import type { Backend } from '../app-state.js'
import type { WidgetEditorState } from '../WidgetEditorController.js'
import { rowPlacement, visibleCanvas } from './row-placement.js'
import { AssetChooserColumns, AssetChooserPicture, AssetChooserResetSpacing, ChooserPlaces, PickedFile, PickedList, PickedModel, typeWord, type ChooserPlace } from './asset-chooser.js'

interface AssetRef extends JsonObject {
  readonly digest: string
  readonly name: string
  readonly size: number
  readonly mediaType: string
  readonly virtualPath: string
}

interface AssetPreview {
  readonly kind: 'image' | 'video' | 'audio'
  readonly src: string
  readonly name: string
  readonly mime?: string
  readonly fallbackSrc?: string
  readonly remoteVideo?: Awaited<ReturnType<typeof originalVideoPreview>>
}

function AssetVideoPreview(props: {
  readonly preview: AssetPreview
  readonly playback: VideoPlaybackState
  readonly audioPreferences: MediaAudioPreferences
  readonly onDimensions: (dimensions: { width: number; height: number }) => void
}) {
  const [preferences, setPreferences] = createSolidSignal({ autoplay: false, muted: props.audioPreferences.muted, loop: false })
  const media = (): VideoNodePreview => {
    if (props.preview.remoteVideo) return props.preview.remoteVideo
    const videoInspection = fileVideoInspection(undefined,
      props.preview.fallbackSrc === undefined ? undefined : { url: props.preview.fallbackSrc })
    return {
      kind: 'video', src: props.preview.src, ...(props.preview.mime ? { mime: props.preview.mime } : {}),
      ...(videoInspection === undefined ? {} : { videoInspection }),
    }
  }
  return <div class="asset-video-preview" data-testid="asset-video-preview">
    <VideoPreview media={media()} playback={props.playback} fallbackSrc={props.preview.fallbackSrc}
      preferences={preferences()} onPreferences={setPreferences} audioPreferences={props.audioPreferences}
      onDimensions={(dimensions) => {
        if (dimensions.width > 0 && dimensions.height > 0) props.onDimensions(dimensions)
      }} />
  </div>
}

type AssetPickerNoun = 'model' | 'latent' | 'image' | 'video' | 'audio' | 'file'

const assetPickerNoun = (kind: string | undefined): AssetPickerNoun =>
  kind?.startsWith('model/') === true ? 'model'
    : kind === 'data/latent' ? 'latent'
      : kind === 'media/image' ? 'image'
        : kind === 'media/video' ? 'video'
          : kind === 'media/audio' ? 'audio' : 'file'

/** A field that takes several files: a list of assets, or one type the engine merges from several. */
const assetPickerMulti = (ed: Pick<WidgetEditorState, 'spec' | 'declaredType' | 'mergeableTypes'>): boolean =>
  ed.spec !== undefined && ed.declaredType !== undefined && assetMultiSelect(ed.declaredType, ed.mergeableTypes)

const isAssetRef = (value: unknown): value is AssetRef => {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  const asset = value as Partial<AssetRef>
  return typeof asset.digest === 'string' && typeof asset.name === 'string' && typeof asset.size === 'number' && typeof asset.mediaType === 'string' && typeof asset.virtualPath === 'string'
}
const isAssetRefArray = (value: unknown): value is readonly AssetRef[] => Array.isArray(value) && value.every(isAssetRef)

export function unresolvedAssetBasename(requested: string): string {
  return requested.split(/[\\/]/).filter(Boolean).at(-1) ?? requested
}

export { mediaAcceptsFile } from '../asset-browser/helpers.js'

function assetPickerState(state: CollectionPanelState, noun: AssetPickerNoun) {
  const message = useAppMessage()
  if (state.kind === 'loading') return <ProductLoading label={message('assets.quickList.loading')} />
  return <ProductEmptyState title={message(`assets.picker.${state.query ? 'noMatch' : 'empty'}.${noun}`)} />
}

export interface AssetFilePickerProps {
  readonly state: Pick<WidgetEditorState, 'spec' | 'declaredType' | 'mergeableTypes' | 'sourceFilename' | 'initial' | 'missingAssetDigest' | 'stagedFile'>
  readonly videoPlayback?: VideoPlaybackMemory | undefined
  readonly backend: () => Backend
  /** The model downloads of this backend and project, so a version that is not downloaded is listed. */
  readonly downloadJobs?: () => ReadonlySignal<readonly ModelDownloadJob[]> | undefined
  /** The host still owns the selection on the same backend. */
  readonly current: () => boolean
  /** An automatic import may commit only while its original target is unchanged. */
  readonly unchanged: () => boolean
  readonly close: () => void
  readonly commitValue: (value: Json) => Promise<boolean>
  setDismissBlocked: (blocked: () => boolean) => void
  setRequestClose: (handler: (close: () => void) => void) => void
  commitImportedFile?: boolean | undefined
  readonly visible?: boolean
  /** Opens recording a sound, as when Record on a node opened the chooser. */
  readonly record?: boolean
}

/** What the open place of the middle column is, as the picker reads it. */
interface BrowseControls {
  readonly selectedId: () => string
  readonly select: (id: string, folder?: string) => void
  readonly folder: () => string
  readonly folders: () => readonly CollectionEntry[]
  readonly navigate: (path: string) => void
  readonly mode: () => CollectionViewMode
  readonly setMode: (mode: CollectionViewMode) => void
}

export const AssetFilePicker: Component<AssetFilePickerProps> = (props) => {
  const message = useAppMessage()
  const videoPlayback = props.videoPlayback ?? new VideoPlaybackMemory()
  const ed = props.state
  const close = props.close
  const commitEditorValue = props.commitValue
  let live = true
  onCleanup(() => { live = false })
  const [assetPreview, setAssetPreview] = createSolidSignal<AssetPreview | undefined>(undefined)
  const [assetPreviewFailed, setAssetPreviewFailed] = createSolidSignal(false)
  const [assetPreviewReason, setAssetPreviewReason] = createSolidSignal<string>()
  /** Natural pixel size of the previewed picture, measured on load. */
  const [assetPreviewDims, setAssetPreviewDims] = createSolidSignal<{ readonly width: number; readonly height: number } | undefined>(undefined)
  /** The browsed items behind the staged selection, by digest and path, so the right column knows their place and age. */
  const [pickedItems, setPickedItems] = createSolidSignal<ReadonlyMap<string, AssetBrowserItem>>(new Map())
  /** The model version behind the staged selection, when the pick came from the model rows. */
  const [assetSelectedModel, setAssetSelectedModel] = createSolidSignal<LogicalModelPickDetail | undefined>(undefined)
  const [assetError, setAssetError] = createSolidSignal<string | undefined>(undefined)
  const [assetUploading, setAssetUploading] = createSolidSignal(false)
  const [recording, setRecording] = createSolidSignal(props.record === true)
  const [refreshTick, setRefreshTick] = createSolidSignal(0)
  const uploadBackend = props.backend()
  const project = activeProjectId()
  let connectionChanged = false
  const [connected, setConnected] = createSolidSignal(uploadBackend.connection.status.get() === 'connected')
  const unsubscribeConnection = uploadBackend.connection.status.subscribe((status) => {
    connectionChanged = true
    setConnected(status === 'connected')
  })
  onCleanup(unsubscribeConnection)
  // The live catalog decides while the picker stays open; byte uploads are refused in the connection too.
  const uploadLimits = uploadBackend.protocol === 'dinkster' ? useSignal(uploadBackend.connection.uploadLimits) : () => undefined
  const uploads = (): boolean => uploadAdmission(uploadLimits(), uploadKind).uploads
  const pickerContextCurrent = (): boolean =>
    live && !connectionChanged && props.unchanged() && activeProjectId() === project
  let assetUploadInput: HTMLInputElement | undefined
  let assetUploadTrigger: HTMLButtonElement | undefined
  const restoreAssetUploadFocus = (): void => {
    queueMicrotask(() => {
      if (live) assetUploadTrigger?.focus()
    })
  }
  // The pending batch's abort handle. Cancel stays USABLE during an upload
  // and aborts through this - without it a server that never answers the
  // POST would leave the dismissal-locked editor with no recovery path.
  let assetUploadAbort: AbortController | undefined
  // The editor does not only close through Cancel: a document/schema/scene
  // rebuild unmounts it from the host. Cleanup must abort the owned batch
  // too, or a stalled POST would outlive its editor indefinitely (the live
  // guard only suppresses the commit, not the network operation).
  onCleanup(() => assetUploadAbort?.abort())
  const [recursive, setRecursive] = createSolidSignal(true)
  const [sort, setSort] = createSolidSignal<AssetSort>('newest')
  const [browse, setBrowse] = createSolidSignal<BrowseControls>()
  const [assetSourcesError, setAssetSourcesError] = createSolidSignal<string | undefined>(undefined)
  const [modelQuery, setModelQuery] = createSolidSignal('')
  const [modelSort, setModelSort] = createSolidSignal<AssetSort>('name')
  const modelResultsId = createUniqueId()
  const [modelFolder, setModelFolder] = createSolidSignal('')
  const [modelSubfolder, setModelSubfolder] = createSolidSignal('')
  const [inspectedModel, setInspectedModel] = createSolidSignal<{ modelId: string; versionId: string }>()
  const unresolvedAsset = ed.spec?.selection !== true && typeof ed.initial === 'string' ? ed.initial : undefined
  const [assetMatchCandidates, setAssetMatchCandidates] = createSolidSignal<readonly AssetRef[]>([])
  const [assetMatchPending, setAssetMatchPending] = createSolidSignal(false)
  const [assetMatchError, setAssetMatchError] = createSolidSignal<string | undefined>(undefined)
  const assetAccept = (): readonly string[] => {
    const accept = ed.spec?.options['accept']
    return Array.isArray(accept) ? accept.filter((value): value is string => typeof value === 'string') : []
  }
  // The wire decoder emits the semantic kind as top-level WidgetSpec.kind.
  // A homogeneous media MIME list supplies the same scope when an older
  // schema omitted it; model kinds are never inferred from names or paths.
  const assetKind = (): string | undefined => {
    const kind = ed.spec?.kind
    return typeof kind === 'string' && kind !== '' ? kind : undefined
  }
  const assetBrowseKind = (): string | undefined => assetKind() ?? mediaKindForAccept(assetAccept())
  const noun = (): AssetPickerNoun => assetPickerNoun(assetBrowseKind())
  // Multi-select (typed-assets pin (5)): the declared outer type gates it -
  // list<asset<T>> / list<ASSET> pick N descriptors committed as ONE
  // array value, and a scalar concrete T with a registered batch-merge
  // provider (mergeableTypes membership) picks N descriptors the engine
  // decodes-each-then-merges into ONE batched T. Every other declaration
  // stays single-select: a pick stages one descriptor and the footer Apply
  // commits it. asset<list<T>> stays single-select (decoder multi-ness).
  const assetMulti = assetPickerMulti(ed)
  const sourceUpload = ed.spec?.allowUpload === true &&
    ed.sourceFilename !== undefined
  const uploadKind = ed.sourceFilename?.kind ?? assetBrowseKind()
  const classifiedMediaKind = ed.spec !== undefined &&
    (uploadKind === 'media/image' || uploadKind === 'media/audio' || uploadKind === 'media/video')
    ? uploadKind
    : undefined
  // The SCALAR MERGE arm specifically (multi-select whose declaration is
  // NOT list-outer): an empty selection cannot commit `[]` there - the
  // declared type is scalar T, and a bare empty array would compile as raw
  // junk the merge provider rejects (zero batches). Applying empty in this
  // mode commits null (unset), mirroring the scalar clear semantics;
  // list-outer declarations keep the pinned `[]` commit.
  const assetScalarMerge = assetMulti &&
    ed.declaredType !== undefined && !assetMultiSelect(ed.declaredType)
  const [assetSelection, setAssetSelection] = createSolidSignal<readonly AssetRef[]>(
    isAssetRefArray(ed.initial) ? ed.initial : isAssetRef(ed.initial) ? [ed.initial] : [],
  )
  const hasInitialValue = ed.initial !== null && ed.initial !== undefined &&
    (!Array.isArray(ed.initial) || ed.initial.length > 0) && ed.initial !== ''
  const refKey = (ref: Pick<AssetRef, 'digest' | 'virtualPath'>): string => JSON.stringify([ref.digest, ref.virtualPath])
  const stageAssetSelection = async (
    change: (current: readonly AssetRef[]) => readonly AssetRef[],
    published: () => void = () => {},
  ): Promise<boolean> => {
    if (!live || !props.current() || activeProjectId() !== project) return false
    const preview = assetPreview()
    if (preview?.kind === 'audio') setAssetPreview({ ...preview })
    setAssetSelection(change(assetSelection()))
    setAssetError(undefined)
    published()
    if (assetSelection().length === 0) {
      setAssetSelectedModel(undefined); setInspectedModel(undefined); clearAssetPreview()
    }
    return true
  }
  const sameAssetRef = (a: AssetRef, b: AssetRef): boolean =>
    a.digest === b.digest && a.virtualPath === b.virtualPath
  /** Append in selection order; picking an already-selected asset removes it. */
  const toggleAssetSelection = (ref: AssetRef, published?: () => void): Promise<boolean> =>
    stageAssetSelection((current) =>
      current.some((r) => sameAssetRef(r, ref))
        ? current.filter((r) => !sameAssetRef(r, ref))
        : [...current, ref],
      published,
    )
  const removeAssetSelection = (index: number): void => {
    void stageAssetSelection((current) => [...current.slice(0, index), ...current.slice(index + 1)], () => {
      const first = assetSelection()[0]
      if (assetSelection().length === 1 && first !== undefined) void publishAssetRefPreview(first)
    })
  }
  const moveAssetSelection = (from: number, to: number): void => {
    void stageAssetSelection((current) => {
      const next = [...current]
      const [moved] = next.splice(from, 1)
      next.splice(to, 0, moved!)
      return next
    })
  }
  /** Generic picks deduplicate; source lists preserve upload order and duplicates. */
  const addAssetSelection = (ref: AssetRef): Promise<boolean> =>
    stageAssetSelection((current) =>
      sourceUpload ? [...current, ref] : current.some((r) => sameAssetRef(r, ref)) ? current : [...current, ref],
    )
  let ownedAssetUrl: string | undefined
  let localPreview = false
  let assetPreviewRequest = 0
  let assetPreviewAbort: AbortController | undefined
  const [previewRef, setPreviewRef] = createSolidSignal<AssetRef>()
  const previewAudio = createMemo(on(() => previewRef()?.digest ?? assetPreview()?.src, () => createAssetAudioPreferences()))
  const replaceAssetPreview = (preview: AssetPreview, ownedUrl?: string): void => {
    assetPreview()?.remoteVideo?.image?.close()
    if (ownedAssetUrl !== undefined && ownedAssetUrl !== ownedUrl) URL.revokeObjectURL(ownedAssetUrl)
    ownedAssetUrl = ownedUrl
    batch(() => {
      setAssetPreviewFailed(false)
      setAssetPreviewReason(undefined)
      setAssetPreviewDims(undefined)
      setAssetPreview(preview)
    })
  }
  /** Drop the staged preview: cancels any in-flight preview fetch and
   * releases the owned object URL. */
  const clearAssetPreview = (): void => {
    localPreview = false
    assetPreview()?.remoteVideo?.image?.close()
    assetPreviewRequest += 1
    assetPreviewAbort?.abort()
    if (ownedAssetUrl !== undefined) URL.revokeObjectURL(ownedAssetUrl)
    ownedAssetUrl = undefined
    setAssetPreviewFailed(false)
    setAssetPreviewReason(undefined)
    setAssetPreviewDims(undefined)
    setAssetPreview(undefined)
  }
  const publishLocalAssetPreview = (file: File): void => {
    const kind = file.type.startsWith('image/')
      ? 'image'
      : file.type.startsWith('video/')
        ? 'video'
        : file.type.startsWith('audio/') ? 'audio' : undefined
    if (kind === undefined) return
    setPreviewRef(undefined)
    localPreview = true
    assetPreviewRequest += 1
    assetPreviewAbort?.abort()
    const url = URL.createObjectURL(file)
    replaceAssetPreview({ kind, src: url, name: file.name }, url)
  }
  const publishAssetRefPreview = (ref: AssetRef): void => { localPreview = false; setPreviewRef(ref) }
  const loadAssetRefPreview = async (ref: AssetRef, asset: AssetView): Promise<void> => {
    const kind = ref.mediaType.startsWith('image/')
      ? 'image'
      : ref.mediaType.startsWith('video/')
        ? 'video'
        : ref.mediaType.startsWith('audio/') ? 'audio' : undefined
    if (kind === undefined) {
      clearAssetPreview()
      return
    }
    const backend = props.backend()
    if (backend.protocol !== 'dinkster') {
      clearAssetPreview()
      setAssetError(message('assets.picker.nativePreviewRequired'))
      return
    }
    const request = ++assetPreviewRequest
    assetPreviewAbort?.abort()
    if (assetPreview()?.kind === 'audio' || assetPreview()?.kind === 'video') {
      assetPreview()?.remoteVideo?.image?.close()
      setAssetPreview(undefined)
    }
    const abort = new AbortController()
    assetPreviewAbort = abort
    const signal = AbortSignal.any([abort.signal, asset.signal])
    try {
      if (kind === 'video') {
        const url = asset.url
        const remoteVideo = await originalVideoPreview(url, ref.mediaType, backend.fileFacts.videoPreview(ref.digest),
          asset.transport, signal)
        if (!live || request !== assetPreviewRequest || signal.aborted || !asset.current() ||
          props.backend() !== backend || activeProjectId() !== project) { remoteVideo.image?.close(); return }
        replaceAssetPreview({ kind, src: url, name: ref.name, remoteVideo })
        const { width, height } = remoteVideo.videoInspection!
        if (width && height) setAssetPreviewDims({ width, height })
        return
      }
      const blob = await asset.blob(signal)
      if (!live || request !== assetPreviewRequest || signal.aborted || !asset.current() ||
        props.backend() !== backend || activeProjectId() !== project) return
      if (blob === undefined) throw new AppFailureError({ key: 'audioPreview.unavailable', retryable: false })
      const url = URL.createObjectURL(new Blob([blob], { type: ref.mediaType }))
      replaceAssetPreview({ kind, src: url, name: ref.name }, url)
    } catch (error) {
      if (live && request === assetPreviewRequest && !signal.aborted && asset.current()) {
        clearAssetPreview()
        setAssetPreviewFailed(true)
        if (kind === 'audio') setAssetPreviewReason(failureMessage(error, message('assets.picker.previewFailed')))
      }
    }
  }
  const remotePreview = createMemo(() => {
    const ref = previewRef()
    return ref === undefined ? undefined : { ref, asset: useAsset(props.backend().connection, ref.digest) }
  }, undefined, { equals: (before, after) => before?.ref.digest === after?.ref.digest && before?.ref.mediaType === after?.ref.mediaType && before?.asset?.key === after?.asset?.key })
  createEffect(() => {
    const selected = remotePreview()
    if (selected === undefined) return
    untrack(() => {
      const keepLocal = localPreview
      if (!keepLocal || selected.asset === undefined) clearAssetPreview()
      if (selected.asset === undefined) { setAssetPreviewFailed(true); return }
      const asset = selected.asset
      const revoke = () => clearAssetPreview()
      asset.signal.addEventListener('abort', revoke, { once: true })
      if (!keepLocal) void loadAssetRefPreview(selected.ref, asset)
      else {
        const preview = assetPreview()
        if (preview?.kind === 'video') setAssetPreview({ ...preview, fallbackSrc: assetRenditionUrl(asset.url, 'video') })
      }
      onCleanup(() => { asset.signal.removeEventListener('abort', revoke); assetPreviewAbort?.abort() })
    })
  })
  const previewPrincipal = createMemo(() => useSignal(props.backend().connection.principalGeneration))
  createEffect(on(() => [props.backend().connection, previewPrincipal()()] as const, () => { if (localPreview) clearAssetPreview() }, { defer: true }))
  onCleanup(() => {
    assetPreviewAbort?.abort()
    assetPreview()?.remoteVideo?.image?.close()
    if (ownedAssetUrl) URL.revokeObjectURL(ownedAssetUrl)
  })

  const usesLogicalModelSource = (): boolean => assetBrowseKind()?.startsWith('model/') === true
  const models = usesLogicalModelSource() && uploadBackend.protocol === 'dinkster' ? createModelInventory({
    connection: () => props.backend().connection,
    folder: modelFolder,
    kind: assetBrowseKind,
    ...(props.downloadJobs === undefined ? {} : { downloadJobs: props.downloadJobs }),
  }) : undefined

  const scope = createMemo(() => pickerScope(assetBrowseKind(), assetAccept()))
  const discovery = createAssetSourceDiscovery(() => props.backend().connection, () => scope().kind,
    () => connected() && ed.spec !== undefined && props.backend().protocol === 'dinkster' && !usesLogicalModelSource())
  const assetSources = discovery.sources
  const mounts = discovery.mounts
  const mountDiscoveryLoading = discovery.page.pending
  const mountDiscoveryError = createMemo(() => {
    const failure = discovery.page.error()
    return failure === undefined ? undefined : pageLoadFailure(failure, message('assets.picker.loadFailed'))
  })
  const loadAssetSources = () => discovery.load()
  let thrownDiscoveryError: unknown
  const waitForDiscovery = createDiscoveryWaiter(() => assetSources() !== undefined || mountDiscoveryError() !== undefined || !mountDiscoveryLoading())

  createEffect(() => {
    untrack(() => {
      if (ed.spec === undefined) return
      const backend = props.backend()
      if (backend.protocol !== 'dinkster') {
        setAssetSourcesError('Asset browsing requires a native Dinkster engine')
        return
      }
      const asset = assetSelection()[0]
      if (asset !== undefined && assetSelection().length === 1 && asset.digest !== ed.missingAssetDigest) void publishAssetRefPreview(asset)
    })
  })

  /** An upload goes to the open place and folder; with All open, to the import folder. */
  const uploadDestination = (): AssetUploadDestination => {
    const controls = browse()
    const id = controls?.selectedId() ?? 'all-mounts'
    if (!id.startsWith('mount:')) return {}
    const folder = controls?.folder() ?? ''
    return { mount: id.slice('mount:'.length), ...(folder ? { folder } : {}) }
  }

  /**
   * Upload one file and stage/commit it. Returns false when the batch must
   * stop: a validation or upload failure (its error must stay visible - a
   * later success would clear it) or an editor that closed mid-flight.
   * The CALLER owns the assetUploading flag so a multi-file batch stays
   * busy end to end instead of flickering between files.
   */
  const pickAsset = async (file: File, signal: AbortSignal): Promise<boolean> => {
    if (ed.spec === undefined) return false
    const backend = props.backend()
    if (backend.protocol !== 'dinkster') {
      setAssetError(message('assets.picker.nativeUploadRequired'))
      return false
    }
    if (!props.current()) return false
    setAssetError(undefined)
    if (transportCandidate(file)) clearAssetPreview()
    else publishLocalAssetPreview(file)
    const current = (): boolean => live && !signal.aborted &&
      props.backend() === backend && activeProjectId() === project
    try {
      const result = await importAssetFile(file, {
        baseUrl: backend.baseUrl, connection: backend.connection, accept: assetAccept(), kind: uploadKind,
        destination: uploadDestination(), current, signal,
      })
      if (result === undefined) return false
      const { asset: ref } = result
      // Uploads stage into the selection like browsed picks; the footer
      // Use button commits. The local file preview is already showing.
      if (assetMulti) {
        if (!await addAssetSelection(ref)) return false
      } else {
        if (!await stageAssetSelection(() => [ref])) return false
      }
      setPreviewRef(ref)
      setAssetSelectedModel(undefined)
      setRefreshTick((tick) => tick + 1)
      return true
    } catch (error) {
      if (current()) {
        setAssetError(failureMessage(error))
      }
      return false
    }
  }

  /**
   * Upload chosen files in order. Sequential on purpose: parallel uploads
   * would race the shared error slot. The batch stops at the first failed or
   * refused file (its error must stay visible) and when the editor closes
   * mid-flight.
   */
  const uploadFiles = (files: readonly File[]): void => {
    void (async () => {
      const abort = new AbortController()
      assetUploadAbort = abort
      setAssetUploading(true)
      try {
        for (const file of assetMulti ? files : files.slice(0, 1)) {
          if (!live || abort.signal.aborted || !(await pickAsset(file, abort.signal))) break
          if (props.commitImportedFile && !assetMulti && pickerContextCurrent()) {
            await commitEditorValue(assetSelection()[0]!)
          }
        }
      } finally {
        if (assetUploadAbort === abort) assetUploadAbort = undefined
        if (live) {
          setAssetUploading(false)
          restoreAssetUploadFocus()
        }
      }
    })()
  }
  // A button's PasteImage opens the picker with the clipboard image already uploading.
  if (ed.stagedFile !== undefined) queueMicrotask(() => uploadFiles([ed.stagedFile!]))

  const pickBrowsedAsset = (item: AssetBrowserItem): void => {
    // Refuse picks while an upload batch is pending: the staged selection
    // must not shift out from under the in-flight POST.
    if (assetUploading()) return
    // Same guard the pick predicate uses: commit derives its descriptor
    // from committableAssetRef, so pickable and committable cannot drift.
    const ref = committableAssetRef(item)
    if (ed.spec === undefined || ref === undefined) return
    setPickedItems((items) => new Map(items).set(refKey(ref), item))
    setAssetSelectedModel(undefined)
    pickAssetRef(ref)
  }

  /** Stage a pick; choosing it again clears it. */
  const pickAssetRef = (ref: AssetRef): void => {
    if (assetUploading()) return
    if (assetMulti) {
      void toggleAssetSelection(ref, () => {
        const first = assetSelection()[0]
        if (assetSelection().length === 1 && first !== undefined) void publishAssetRefPreview(first)
      })
      return
    }
    void stageAssetSelection((current) => current.some((selected) => sameAssetRef(selected, ref)) ? [] : [ref], () => {
      if (assetSelection().length > 0) void publishAssetRefPreview(ref)
    })
  }

  const pickLogicalModelRef = (ref: AssetRef, detail: LogicalModelPickDetail): void => {
    if (assetUploading()) return
    if (!assetMulti) {
      void stageAssetSelection((current) => current.some((selected) => selected.digest === ref.digest) ? [] : [ref], () => {
        setAssetSelectedModel(detail)
      })
      return
    }
    void stageAssetSelection((current) =>
      current.some((selected) => selected.digest === ref.digest)
        ? current.filter((selected) => selected.digest !== ref.digest)
        : [...current, ref],
      () => setAssetSelectedModel(assetSelection().some((selected) => selected.digest === ref.digest) ? detail : undefined),
    )
  }

  const retryAssetMatch = async (): Promise<void> => {
    if (unresolvedAsset === undefined || assetMatchPending()) return
    const backend = props.backend()
    if (backend.protocol !== 'dinkster') {
      setAssetMatchError(message('assets.picker.nativeMatchRequired'))
      return
    }
    setAssetMatchPending(true)
    try {
      const matches = await backend.connection.guessAssets([unresolvedAsset])
      if (!live) return
      setAssetMatchCandidates(matches.flatMap((match) => match.candidates.flatMap((candidate) => {
        const ref = assetGuessCandidateToRef(candidate)
        return ref === undefined ? [] : [{ ...ref }]
      })))
      setAssetMatchError(undefined)
    } catch (error) {
      if (live) setAssetMatchError(failureMessage(error))
    } finally {
      if (live) setAssetMatchPending(false)
    }
  }

  const pickMatchedAsset = (ref: AssetRef): void => {
    setAssetSelectedModel(undefined)
    pickAssetRef(ref)
  }

  const abortAssetUploadAndClose = (): void => {
    assetUploadAbort?.abort()
    close()
  }

  const assetAccess = (digest: string) => useAsset(props.backend().connection, digest)
  const placeLabel = (id: string): string => {
    if (id === 'all-mounts') return message('assets.place.all')
    const mountId = id.replace(/^mount:/, '')
    return assetPlaceLabel(mountId, message, mounts().find((mount) => mount.id === mountId)?.name)
  }
  // The picker is the common collection surface in pick mode: mount
  // adapters wrap into CollectionSources (asset items ride as opaque entry
  // refs), and the widget's MIME accept + semantic kind become the pick
  // predicate. Each source asks for folder rows, which the places column draws.
  const assetPanelSources = createMemo((): readonly CollectionSource[] => {
    const adapters = assetSources() ?? []
    if (usesLogicalModelSource() || mountDiscoveryError() !== undefined || adapters.length === 0) return []
    const connection = props.backend().connection
    const fixedKind = assetBrowseKind()
    const ids = adapters.map((adapter) => adapter.id.slice('mount:'.length))
    const names = Object.fromEntries(ids.map((id) => [id, placeLabel(id)]))
    let matches: Promise<readonly CollectionEntry[]> | undefined
    const exactMatches = () => matches ??= unresolvedAsset === undefined ? Promise.resolve([])
      : connection.guessAssets([unresolvedAsset]).then((results) => results.flatMap((result) => result.candidates.flatMap((candidate) => {
        const ref = assetGuessCandidateToRef(candidate)
        const mount = candidate.mountId
        if (ref === undefined || mount === undefined || !ids.includes(mount) ||
          candidate.name !== unresolvedAssetBasename(unresolvedAsset)) return []
        const entry = assetEntryOf(normalizeMountEntry(`mount:${mount}`, placeLabel(mount), { ...ref,
          ...(candidate.kind === undefined ? {} : { kind: candidate.kind }),
        }))
        return assetEntryPickable(assetAccept(), fixedKind)(entry) ? [entry] : []
      }))).catch(() => [])
    return [mountAssetSource(connection, ids, { names }), ...ids.map((id) => mountAssetSource(connection, id, { folders: true, names }))].map((adapter) => {
      const { kind, accept } = scope()
      const source = assetCollectionSource(adapter, { ...(kind && { fixedKind: kind }), ...(accept && { accept }) })
      return {
        ...source,
        label: placeLabel(adapter.id),
        filters: [],
        page: async (request) => {
          // Pin exact names only in the opening list; searches and folder navigation keep their own scope.
          const [page, preferred] = await Promise.all([source.page(request),
            request.query === '' && !request.folder ? exactMatches() : Promise.resolve([])])
          const first = preferred.filter((entry) => {
            const item = assetItemOf(entry)!
            return (adapter.id === 'all-mounts' || item.source.id === adapter.id) &&
              (request.recursive !== false || item.virtualPath === `mounts/${item.source.id.slice('mount:'.length)}/${item.name}`)
          })
          const pinned = new Set(first.map((entry) => entry.id))
          return { ...page, items: [...(request.cursor === undefined ? first : []), ...page.items.filter((entry) => !pinned.has(entry.id))] }
        },
      }
    })
  })
  const filesPanelSources = createMemo((): readonly CollectionSource[] => {
    const ready = assetPanelSources()
    if (ready.length > 0) return ready
    return [{
      id: 'all-mounts',
      label: message('assets.place.all'),
      filters: [],
      page: async (request) => {
        if (assetSourcesError() !== undefined) throw new Error(assetSourcesError()!)
        const currentError = mountDiscoveryError()
        if (currentError !== undefined) {
          if (thrownDiscoveryError === currentError) {
            await loadAssetSources()
            const retriedError = mountDiscoveryError()
            if (retriedError !== undefined) {
              thrownDiscoveryError = retriedError
              throw retriedError
            }
          } else {
            thrownDiscoveryError = currentError
            throw currentError
          }
        }
        if (assetSources() === undefined) {
          await waitForDiscovery(request.signal)
          if (assetSourcesError() !== undefined) throw new Error(assetSourcesError()!)
          const nextError = mountDiscoveryError()
          if (nextError !== undefined) {
            thrownDiscoveryError = nextError
            throw nextError
          }
        }
        return { items: [] }
      },
    }]
  })
  // Reopening the editor shows the CURRENT asset(s) selected: digest is
  // content identity; a stored virtualPath additionally pins the exact row
  // when the same bytes appear at several paths. Uploaded assets store
  // virtualPath '' and match by digest alone. Multi-select matches against
  // the LIVE selection so browse-side cards reflect toggles made during this open.
  const matchesRef = (entry: CollectionEntry, current: AssetRef): boolean => {
    const item = assetItemOf(entry)
    return item?.digest === current.digest && (current.virtualPath === '' || item?.virtualPath === current.virtualPath)
  }
  const pickedIndex = (entry: CollectionEntry): number => assetSelection().findIndex((ref) => matchesRef(entry, ref))
  const matchesCurrentAsset = (entry: CollectionEntry): boolean => pickedIndex(entry) >= 0
  const pickAssetEntry = (entry: CollectionEntry): void => {
    const item = assetItemOf(entry)
    if (item) pickBrowsedAsset(item)
  }

  /** A picked file as an entry, from the browsed item when there is one, else from the stored ref and the field's kind. */
  const pickedEntry = (ref: AssetRef): CollectionEntry => {
    const item = pickedItems().get(refKey(ref))
    const mount = /^mounts\/([^/]+)\//u.exec(ref.virtualPath)?.[1]
    const kind = assetBrowseKind()
    return assetEntryOf(item ?? {
      id: ref.digest, name: ref.name, mediaType: ref.mediaType, size: ref.size, digest: ref.digest, virtualPath: ref.virtualPath,
      ...(kind === undefined ? {} : { kind }),
      source: mount === undefined ? { id: 'all-assets', label: message('assets.source.all') } : { id: `mount:${mount}`, label: placeLabel(mount) },
    })
  }
  /** Where a picked file is, in words: "Imports" or "Inputs / faces". */
  const pickedPlace = (ref: AssetRef): string | undefined => {
    const parts = /^mounts\/([^/]+)\/(.*)$/u.exec(ref.virtualPath)
    if (parts === null) return undefined
    return [placeLabel(parts[1]!), ...parts[2]!.split('/').slice(0, -1)].join(' / ')
  }
  /** Where a picked model is, using the readable model folder name once known (never the raw mount ID). */
  const pickedModelPlace = (ref: AssetRef): string | undefined => {
    const parts = /^mounts\/([^/]+)\/(.*)$/u.exec(ref.virtualPath)
    if (parts === null) return undefined
    const location = models?.locations().find((loc) => loc.mounts.includes(parts[1]!))
    if (location === undefined) return undefined
    return [assetPlaceLabel(location.id, message), ...parts[2]!.split('/').slice(0, -1)].join(' / ')
  }
  /** The picked file's path on the engine's machine. */
  const pickedPath = (ref: AssetRef): string | undefined => {
    const parts = /^mounts\/([^/]+)\/(.*)$/u.exec(ref.virtualPath)
    const root = parts === null ? undefined : mounts().find((mount) => mount.id === parts[1])?.path
    if (parts === null || root === undefined) return ref.virtualPath || undefined
    const separator = root.includes('\\') && !root.includes('/') ? '\\' : '/'
    return `${root.replace(/[\\/]$/u, '')}${separator}${parts[2]!.split('/').join(separator)}`
  }

  // Models: the rows of every model of the field's type, from every model folder.
  const modelTypeLabel = useModelKindLabel('singular')
  const modelTypesLabel = useModelKindLabel()
  const versionPath = (model: LogicalModel, variant: LogicalModelVariant): string | undefined =>
    models?.localRef(model, variant)?.virtualPath.replace(/^mounts\/[^/]+\//u, '')
  const modelsOfType = createMemo((): readonly LogicalModel[] => {
    const kind = assetBrowseKind()
    if (models === undefined || kind === undefined) return []
    return models.visible(kind, modelQuery())
  })
  /** The folders inside the open model folder that hold models of this type. */
  const modelSubfolders = createMemo((): readonly string[] => modelFolder() === '' ? [] : [...new Set(modelsOfType().flatMap((model) =>
    model.variants.flatMap((variant) => {
      const file = versionPath(model, variant)
      return file?.includes('/') ? [file.split('/')[0]!] : []
    })))].sort((left, right) => left.localeCompare(right)))
  const shownModels = createMemo((): readonly LogicalModel[] => {
    const subfolder = modelSubfolder()
    const shown = subfolder === '' ? modelsOfType() : modelsOfType().flatMap((model) => {
      const variants = model.variants.filter((variant) => versionPath(model, variant)?.startsWith(`${subfolder}/`) === true)
      return variants.length > 0 ? [{ ...model, variants }] : []
    })
    if (modelSort() === 'name' || models === undefined) return shown
    const keyed = shown.map((model) => ({ model, newest: models.newestAt(model), file: models.firstFile(model) }))
    keyed.sort(modelSort() === 'newest' ? (left, right) => right.newest - left.newest : (left, right) => left.file.localeCompare(right.file))
    return keyed.map((entry) => entry.model)
  })
  const modelRows = createMemo((): readonly ProductModel[] => models?.rows(shownModels(), () => '', { age: assetAgeLabel }) ?? [])
  const modelDetail = (modelId: string, versionId: string): LogicalModelPickDetail | undefined => {
    const found = models?.resolve(shownModels(), modelId, versionId) ?? models?.resolve(modelsOfType(), modelId, versionId)
    if (found === undefined) return undefined
    const localRef = models?.localRef(found.model, found.variant)
    return { modelName: found.model.displayName, aliases: found.model.aliases, variant: { ...found.variant, ...(localRef === undefined ? {} : { localRef }) } }
  }
  const modelKeyOf = (model: LogicalModel): string => JSON.stringify([model.kind, model.logicalId])
  const versionKeyOf = (variant: LogicalModelVariant): string => JSON.stringify([variant.variantId, variant.digest ?? null])
  const selectedModelKeys = createMemo(() => {
    const selectedDigests = new Set(assetSelection().map((ref) => ref.digest))
    if (selectedDigests.size === 0) return []
    return modelsOfType().flatMap((model) => model.variants
      .filter((variant) => {
        const digest = models?.localRef(model, variant)?.digest
        return digest !== undefined && selectedDigests.has(digest)
      })
      .map((variant) => ({ modelId: modelKeyOf(model), versionId: versionKeyOf(variant) })))
  })
  /** The version the right column shows: the one last pressed, else the picked one. */
  const shownModelKeys = (): { modelId: string; versionId: string } | undefined => inspectedModel() ?? selectedModelKeys()[0]
  const shownModel = createMemo(() => {
    const keys = shownModelKeys()
    if (keys === undefined || models === undefined) return undefined
    const found = models.resolve(modelsOfType(), keys.modelId, keys.versionId)
    const row = models.rows(found === undefined ? [] : [found.model], () => '')[0]
    const version = row?.versions.find((candidate) => candidate.id === keys.versionId)
    if (found === undefined || row === undefined || version === undefined) return undefined
    const file = versionPath(found.model, found.variant)
    const location = models.providersFor(found.variant)[0]?.id
    return {
      name: found.model.displayName,
      type: modelTypeLabel(found.model.kind),
      version: [row.versions.length > 1 ? version.name : undefined, version.size].filter(Boolean).join(', '),
      place: location === undefined ? undefined : [assetPlaceLabel(location, message), ...(file?.split('/').slice(0, -1) ?? [])].join(' / '),
      facts: version.facts ?? [],
    }
  })
  const modelPlaces = (): readonly ChooserPlace[] => [
    { id: '', label: message('assets.place.all'), icon: LayoutGrid },
    ...(models?.locations() ?? []).map((location) => ({ id: location.id, label: assetPlaceLabel(location.id, message), icon: Folder })),
  ]

  props.setDismissBlocked(assetUploading)
  props.setRequestClose((finish) => { assetUploadAbort?.abort(); finish() })

  const recordable = (): boolean => classifiedMediaKind === 'media/audio' && ed.spec?.allowUpload === true
  /** With nothing picked, a stored value can still be cleared. */
  const canClear = (): boolean => assetSelection().length === 0 && hasInitialValue
  const useLabel = (): string => {
    const count = assetSelection().length
    if (usesLogicalModelSource()) return message('assets.chooser.useModel', { type: typeWord(modelTypeLabel(assetBrowseKind() ?? 'model/other')) })
    return assetMulti && count > 1 ? message(`assets.chooser.useMany.${noun()}`, { count }) : message(`assets.chooser.use.${noun()}`)
  }
  const commit = (): void => {
    if (!pickerContextCurrent()) { setAssetError(message('widgetEditor.commitRefused')); return }
    const selection = assetSelection()
    if (!assetMulti) { void commitEditorValue(selection[0] ?? null); return }
    const committed = usesLogicalModelSource()
      ? selection.filter((ref, index) => selection.findIndex((candidate) => candidate.digest === ref.digest) === index)
      : selection
    void commitEditorValue(assetScalarMerge && committed.length === 0 ? null : [...committed])
  }
  const saveRecording = async (file: File): Promise<boolean> => {
    const abort = new AbortController()
    assetUploadAbort = abort
    setAssetUploading(true)
    try { return await pickAsset(file, abort.signal) }
    finally {
      if (assetUploadAbort === abort) assetUploadAbort = undefined
      if (live) setAssetUploading(false)
    }
  }

  const PickedColumn = () => <><aside class="asset-chooser-picked" data-testid="asset-selection-summary" aria-label={message('assets.selection.title')}
    data-has-selection={assetSelection().length > 0}>
    <Show when={!recording()} fallback={<AudioRecorder disabled={assetUploading()} onSave={saveRecording} onDone={() => setRecording(false)} />}>
      <Show when={!usesLogicalModelSource()} fallback={
        <Show when={shownModel()} fallback={
          <Show when={assetSelection()[0]} keyed fallback={
            <Show when={assetPreview()} fallback={<h3 class="asset-chooser-name">{message('assets.selection.empty.title')}</h3>}>
              {(preview) => <div class="asset-chooser-picked-file">
                <AssetChooserPicture resizable={preview().kind !== 'audio'}><PickedPicture /></AssetChooserPicture>
                <h3 class="asset-chooser-name">{preview().name}</h3>
              </div>}
            </Show>
          }>
            {(ref) => {
              const path = pickedPath(ref)
              return <PickedModel name={ref.name} type={modelTypeLabel(assetBrowseKind() ?? 'model/other')}
                version={ref.size !== undefined ? formatByteSize(ref.size) : ''}
                place={pickedModelPlace(ref)}
                reservePlace
                facts={path ? [{ label: message('assets.models.fileLabel'), value: <span class="asset-model-file" dir="ltr">{path}</span> }] : []} />
            }}
          </Show>
        }>
          {(shown) => <PickedModel name={shown().name} type={shown().type} version={shown().version} place={shown().place} facts={shown().facts} />}
        </Show>
      }>
        <Show when={assetSelection().length < 2} fallback={
          <PickedList entries={assetSelection().map(pickedEntry)} assetAccess={assetAccess} onMove={moveAssetSelection} onRemove={removeAssetSelection} />
        }>
          <Show when={assetSelection()[0]} fallback={
            <Show when={assetPreview()} fallback={<>
              <h3 class="asset-chooser-name">{message('assets.selection.empty.title')}</h3>
              <Show when={unresolvedAsset !== undefined}><p class="asset-chooser-fact">{message('assets.selection.missingFile', { name: unresolvedAssetBasename(unresolvedAsset!) })}</p></Show>
            </>}>
              {(preview) => <div class="asset-chooser-picked-file">
                <AssetChooserPicture resizable={preview().kind !== 'audio'}><PickedPicture /></AssetChooserPicture>
                <h3 class="asset-chooser-name">{preview().name}</h3>
              </div>}
            </Show>
          }>
            {(ref) => <PickedFile entry={pickedEntry(ref())} assetAccess={assetAccess} measured={assetPreviewDims()} place={pickedPlace(ref())} path={pickedPath(ref())}
              video={assetPreview()?.remoteVideo?.videoInspection}
              {...(assetPreview() !== undefined || assetPreviewFailed() ? { picture: <PickedPicture /> } : {})} />}
          </Show>
        </Show>
      </Show>
    </Show>
  </aside><ProductScrollbar /></>

  const PickedPicture = () => <>
    <Show when={assetPreviewFailed() && !assetPreview()}>
      <ProductPanelMessage tone="error" message={assetPreviewReason() ?? message('assets.picker.previewFailed')} />
    </Show>
    <Show when={assetPreview()}>
      {(preview) => (
        <Show when={preview().kind === 'audio' ? preview() : undefined} keyed fallback={
        <Show when={preview().kind === 'video'} fallback={
          <Show when={!assetPreviewFailed()} fallback={
            <div class="asset-preview asset-preview-fallback" data-testid="asset-image-fallback" role="status">
              <span>{message('assets.preview.unavailable')}</span>
              <PreviewDownload class="" download={preview()} label={message('assets.chooser.openImage')} />
            </div>
          }>
            <ProductImage place="preview" src={preview().src} alt={message('assets.preview.alt', { name: preview().name })} loading="eager" draggable
              onError={() => setAssetPreviewFailed(true)}
              onLoad={(event) => {
                const { naturalWidth, naturalHeight } = event.currentTarget
                if (naturalWidth > 0 && naturalHeight > 0) setAssetPreviewDims({ width: naturalWidth, height: naturalHeight })
              }} />
          </Show>
        }>
          <AssetVideoPreview preview={preview()} playback={videoPlayback.for(JSON.stringify(['asset', preview().fallbackSrc ?? preview().src]))} audioPreferences={previewAudio()} onDimensions={setAssetPreviewDims} />
        </Show>
        }>
          {(audio) => <Show when={props.visible !== false}><AudioTransport media={{ kind: 'audio', src: audio.src }} audioPreferences={previewAudio()} decodeWaveform /></Show>}
        </Show>
      )}
    </Show>
  </>

  const FilesColumn = () => <section class="asset-chooser-files" aria-label={message(`assets.chooser.files.${noun()}`)}>
    <Show when={connected()} fallback={<ProductEmptyState title={message('choiceList.backendOffline')} />}>
      <CollectionPanel
        variant="select"
        errorMessage={message('assets.picker.loadFailed')}
        sources={filesPanelSources()}
        pageSize={60}
        pagination="scroll"
        virtualize
        recursive={recursive()}
        sort={sort()}
        hostFolders
        hideCount
        keepControlsOnError
        immediateLoading
        refreshTick={refreshTick}
        navigation={(controls) => { setBrowse(controls); return <></> }}
        toolbarActions={(sourceId) => <>
          <AssetOptionsMenu sort={sort()} onSort={setSort} subfolders={sourceId === 'all-mounts' ? undefined : recursive()} onSubfolders={setRecursive} />
          <Show when={browse()}>{(controls) => <AssetViewSwitch mode={controls().mode()} onMode={controls().setMode} />}</Show>
        </>}
        entryContent={(entry, _selected, scope) => {
          const index = () => pickedIndex(entry())
          const picked = () => index() < 0 ? undefined : assetMulti ? index() + 1 : true as const
          return <Show when={scope.mode() === 'grid'} fallback={<AssetRow entry={entry()} assetAccess={assetAccess} picked={picked()} />}>
            <AssetCard entry={entry()} assetAccess={assetAccess} picked={picked()} />
          </Show>
        }}
        pick={{
          pickable: assetEntryPickable(assetAccept(), assetBrowseKind()),
          onPick: pickAssetEntry,
          selected: matchesCurrentAsset,
          multi: assetMulti,
        }}
        initialSelection={matchesCurrentAsset}
        modeKey={VIEW_PREFERENCE_KEY}
        defaultMode={assetBrowseKind() === 'media/audio' || assetBrowseKind() === 'document/text' ? 'list' : assetBrowseKind()?.startsWith('media/') === true ? 'grid' : 'list'}
        searchPriority="primary"
        searchLabel={message(`assets.chooser.search.${noun()}`)}
        searchPlaceholder={message(`assets.chooser.search.${noun()}`)}
        renderState={(state) => {
          if (state.kind === 'empty' && assetSourcesStatus(assetSources(), assetSourcesError()) === 'empty') {
            return <ProductEmptyState title={message('assets.picker.noFolders')} />
          }
          if (mountDiscoveryError() && (state.kind === 'empty' || state.kind === 'no-match')) return <></>
          return assetPickerState(state, noun())
        }}
      />
    </Show>
  </section>

  const ModelsColumn = () => <section class="asset-chooser-files asset-models" aria-label={message('assets.models.title')}>
    <Show when={connected()} fallback={<ProductEmptyState title={message('choiceList.backendOffline')} />}>
    <div class="collection-toolbar">
      <span class="collection-search-field">
        <ProductSearchInput value={modelQuery()} placeholder={message('assets.chooser.searchModels', { types: typeWord(modelTypesLabel(assetBrowseKind() ?? 'model/other')) })}
          aria-label={message('assets.chooser.searchModels', { types: typeWord(modelTypesLabel(assetBrowseKind() ?? 'model/other')) })}
          clearLabel={message('assets.chooser.clearModelSearch', { types: typeWord(modelTypesLabel(assetBrowseKind() ?? 'model/other')).toLocaleLowerCase() })}
          density="panel" data-testid="asset-models-search" role="combobox" aria-autocomplete="list" aria-expanded="true" aria-haspopup="listbox"
          aria-controls={modelResultsId} aria-busy={models?.loading() ?? false} autocomplete="off"
          onInput={(event) => setModelQuery(event.currentTarget.value)} />
      </span>
      <AssetOptionsMenu sort={modelSort()} onSort={setModelSort} more={[
        { label: message('assets.models.refresh'), icon: RotateCw, disabled: models?.loading() ?? true, onSelect: () => { void models?.load() } },
      ]} />
    </div>
    <div class="collection-content asset-model-rows" id={modelResultsId}>
      <Show when={!(models?.loading() ?? true) || models?.loadFailed() || models?.partialError()} fallback={<Show when={models?.page.loading()}><ProductLoading label={message('library.models.loading')} /></Show>}>
        <Show when={modelRows().length > 0} fallback={
          <Show when={models?.loadFailed() ?? models?.partialError()} keyed fallback={<Show when={!models?.reading()}>
            <ProductEmptyState title={message(modelQuery().trim() ? 'library.models.noMatch' : 'library.models.empty')} />
          </Show>}>
            {(failure) => <ProductPanelMessage tone="error" message={failure.message}
              action={failure.retryable ? <ProductRetryButton pending={models?.page.pending()} onClick={() => models?.load()} /> : undefined} />}
          </Show>
        }>
          <ProductModelList label={message('assets.models.title')} models={modelRows()} icon={ASSET_FAMILY_ICONS.model} factsLine
            selected={selectedModelKeys()} inlineDetails={false} checkSelected
            onSelect={(modelId, versionId) => setInspectedModel({ modelId, versionId })}
            onChoose={(modelId, versionId) => {
              const detail = modelDetail(modelId, versionId)
              if (detail?.variant.localRef !== undefined) pickLogicalModelRef(detail.variant.localRef, detail)
            }} />
        </Show>
      </Show>
      <Show when={models?.reading()}>{(progress) => <div class="asset-scan-progress" role="status">
        <span>{message('library.models.reading')}</span>
        <ProductProgress label={message('library.models.reading')} value={progress().bytesTotal > 0 ? progress().bytesDone / progress().bytesTotal : undefined} />
      </div>}</Show>
      <Show when={modelRows().length > 0 ? (models?.loadFailed() ?? models?.partialError()) : undefined} keyed>{(failure) => <ProductPanelMessage tone="error" message={failure.message}
        action={failure.retryable ? <ProductRetryButton pending={models?.page.pending()} onClick={() => models?.load()} /> : undefined} />}</Show>
    </div>
    <ProductScrollbar />
    </Show>
  </section>

  return (
    <div class="widget-editor asset-editor widget-modal-editor asset-chooser" data-testid="asset-editor"
      data-dismiss-blocked={assetUploading() ? 'uploading' : undefined}>
      {/* Escape and outside dismissal refuse while an upload batch runs;
          explicit Cancel remains the recovery path and aborts the owned
          upload before closing. The host's window-capture dismissal runs
          before this body sees the event, so the refusal is advertised
          through data-dismiss-blocked. */}
      <Show when={connected() && usesLogicalModelSource() && unresolvedAsset !== undefined}>
        <section class="asset-unresolved-import" data-testid="asset-unresolved-import" aria-label={message('assetImport.resolution')}>
          <header class="asset-section-heading">
            <div>
              <span class="asset-section-eyebrow">{message('assetImport.unresolved')}</span>
              <h3>{message('assetImport.chooseReplacement')}</h3>
            </div>
            <Show when={assetMatchError() !== undefined} fallback={<ProductButton size="compact"
              type="button"
              icon={RotateCw}
              data-testid="asset-retry-match"
              loading={assetMatchPending()} disabled={assetUploading()}
              onClick={() => { void retryAssetMatch() }}
            >
              {message('common.refresh')}
            </ProductButton>}><ProductRetryButton data-testid="asset-retry-match" pending={assetMatchPending()} disabled={assetUploading()} onClick={retryAssetMatch} /></Show>
          </header>
          <p>{message('assetImport.hint')}</p>
          <dl class="widget-modal-metadata">
            <dt>{message('assetImport.requested')}</dt><dd><ProductFullPath value={unresolvedAsset!} /></dd>
            <dt>{message('assetImport.fileName')}</dt><dd>{unresolvedAssetBasename(unresolvedAsset!)}</dd>
            <dt>{message('assetImport.expectedKind')}</dt><dd>{assetKind() ?? message('assetImport.unspecified')}</dd>
            <dt>{message('assetImport.acceptedTypes')}</dt><dd>{assetAccept().length > 0 ? assetAccept().join(', ') : message('assetImport.unspecified')}</dd>
          </dl>
          <Show when={assetMatchError()}>{(text) => (
            <ProductNotice tone="error" testId="asset-match-error">{text()}</ProductNotice>
          )}</Show>
          <Show when={!assetMatchPending() && assetMatchCandidates().length === 0 && assetMatchError() === undefined}>
            <ProductPanelMessage tone="empty" message={message('assets.match.noExactLocal')} />
          </Show>
          <div class="asset-match-candidates">
            <Show when={assetMatchCandidates().length > 0}>
              <ProductSelect aria-label={message('assets.match.label')} placeholder={message('assets.match.choose')} disabled={assetUploading()}
                options={assetMatchCandidates().map((candidate) => ({
                  value: refKey(candidate), label: candidate.name, path: candidate.virtualPath,
                }))}
                value={assetSelection()[0] ? refKey(assetSelection()[0]!) : undefined}
                {...(assetMulti ? { selectedValues: assetSelection().map(refKey) } : {})}
                onSelect={(value) => {
                  const candidate = assetMatchCandidates().find((candidate) => refKey(candidate) === value)
                  if (candidate) pickMatchedAsset(candidate)
                }} />
              <For each={assetSelection().filter((selected) => assetMatchCandidates().some((candidate) =>
                candidate.digest === selected.digest && candidate.virtualPath === selected.virtualPath))}>
                {(selected) => <section data-testid="asset-match-selected">
                  <strong>{selected.name}</strong>
                  <ProductPath plain value={selected.virtualPath} />
                  <dl class="asset-selection-facts">
                    <dt>{message('assets.fact.size')}</dt><dd>{formatByteSize(selected.size)}</dd>
                    <dt>{message('assets.fact.digest')}</dt><dd><ProductPath plain value={selected.digest} /></dd>
                  </dl>
                </section>}
              </For>
            </Show>
          </div>
          <ProductNotice tone="info" testId="asset-not-on-disk">{message('assets.logicalModel.notOnDisk')}</ProductNotice>
        </section>
      </Show>
      <Show when={connected() && assetError()}>{(text) => <ProductNotice tone="error" testId="asset-error">{text()}</ProductNotice>}</Show>
      <AssetChooserColumns connected={connected()} models={usesLogicalModelSource()} folders={
          <Show when={!usesLogicalModelSource()} fallback={
            <ChooserPlaces label={message('assets.place.label')} places={modelPlaces()} selectedId={modelFolder()} folder={modelSubfolder()}
              folders={modelSubfolder() === '' ? modelSubfolders().map((name) => ({ id: name, label: name })) : []}
              onSelect={(id) => { setModelFolder(id); setModelSubfolder(''); setInspectedModel(undefined) }}
              onFolder={setModelSubfolder} onOpenFolder={setModelSubfolder} />
          }>
            <ChooserPlaces label={message('assets.place.label')}
              places={assetSources() !== undefined ? assetPanelSources().map((source) => ({ id: source.id, label: source.label, icon: source.id === 'all-mounts' ? LayoutGrid : Folder })) : []}
              selectedId={browse()?.selectedId() ?? ''} folder={browse()?.folder() ?? ''}
              folders={browse() && browse()!.selectedId() !== 'all-mounts'
                ? browse()!.folders().filter((entry) => entry.folder?.count !== 0).map((entry) => ({ id: entry.id, label: entry.title, tooltip: entry.folder?.path }))
                : []}
              status={<>
                <Show when={mountDiscoveryLoading() && assetSources() === undefined}>
                  <span class="asset-chooser-places-note" role="status">{message('assets.place.loadingPlaces')}</span>
                </Show>
                <Show when={!mountDiscoveryLoading() && mountDiscoveryError() !== undefined && assetSources() === undefined}>
                  <ProductInlineProblem message={message('assets.place.findFailed')} />
                </Show>
                <Show when={discovery.probing() && discovery.probeFailures().length === 0}>
                  <span class="asset-chooser-places-note" role="status">{message('assets.place.checkingMore')}</span>
                </Show>
                <Show when={discovery.probeFailures().length > 0}>
                  <ProductInlineProblem
                    message={message('assets.place.probeFailed', { places: new Intl.ListFormat(activeLocale.get().tag, { type: 'conjunction' }).format(discovery.probeFailures().map((f) => placeLabel(f.mountId))) })}
                    retryPresentation="text"
                    onRetry={() => discovery.retryProbes()}
                    retryPending={discovery.probing()} />
                </Show>
              </>}
              onSelect={(id) => { const controls = browse(); if (!controls) return; if (id === controls.selectedId()) controls.navigate(''); else { setRecursive(true); controls.select(id) } }}
              onFolder={(path) => browse()?.navigate(path)}
              onOpenFolder={(id) => { const controls = browse(); if (!controls) return; const entry = controls.folders().find((candidate) => candidate.id === id); if (entry) controls.navigate(entry.folder?.path ?? '') }} />
          </Show>
        } files={<Show when={usesLogicalModelSource()} fallback={<FilesColumn />}><ModelsColumn /></Show>}
        picked={<PickedColumn />} />
      <ProductActionFooter status={<Show when={connected() && uploads() && !usesLogicalModelSource() && !recording()}>
        <div class="asset-chooser-bring">
          <ProductButton type="button" data-testid="asset-upload-trigger" icon={Upload} ref={(element) => { assetUploadTrigger = element }}
            disabled={assetUploading()} onClick={() => assetUploadInput?.click()}>
            {message(assetUploading() ? 'assets.chooser.uploading' : 'assets.chooser.upload')}
          </ProductButton>
          <Show when={recordable()}>
            <ProductButton type="button" data-testid="asset-record" icon={Mic} disabled={assetUploading()} onClick={() => setRecording(true)}>{message('inNodeAudio.record')}</ProductButton>
          </Show>
        </div>
      </Show>}>
        <ProductFileInput ref={(element) => { assetUploadInput = element }} multiple={assetMulti}
          accept={pickerAccept(assetAccept())}
          disabled={assetUploading() || !connected() || !uploads() || usesLogicalModelSource()}
          onCancel={restoreAssetUploadFocus}
          onChange={(event) => {
            const files = Array.from(event.currentTarget.files ?? [])
            event.currentTarget.value = ''
            uploadFiles(files)
          }} />
        <Show when={!recording() && canClear()}>
          <ProductButton icon={Eraser} type="button" data-testid="asset-clear" disabled={assetUploading()} onClick={commit}>
            {message('assets.chooser.clear')}
          </ProductButton>
        </Show>
        <ProductButton icon={X} type="button" data-testid="asset-cancel" onClick={() => { if (recording()) { assetUploadAbort?.abort(); setRecording(false) } else abortAssetUploadAndClose() }}>{message('common.cancel')}</ProductButton>
        <Show when={!recording() && assetSelection().length > 0}>
          <ProductButton icon={Check} variant="accent" type="button" data-testid="asset-apply" disabled={assetUploading()} onClick={commit}>
            {useLabel()}
          </ProductButton>
        </Show>
      </ProductActionFooter>
    </div>
  )
}

export interface AssetPickerProps extends Omit<AssetFilePickerProps,
  'state' | 'setDismissBlocked' | 'setRequestClose' | 'commitImportedFile'> {
  readonly title?: string
  readonly state: AssetFilePickerProps['state'] & Pick<WidgetEditorState, 'label'>
  readonly quickList?: Omit<AssetQuickListProps,
    'state' | 'backend' | 'close' | 'commitValue' | 'commitPending' | 'commitError' | 'browse' | 'add'>
  readonly commitPending: () => boolean
  readonly commitError: () => string | undefined
  readonly sourceAuthority?: () => unknown
  readonly onFileImport?: (file: File) => void
  readonly onBackdropPointerDown?: (event: PointerEvent) => void
}

/** The shared quick list, Browse all modal, and system-file handoff. */
export const AssetPicker: Component<AssetPickerProps> = (props) => {
  const ed = props.state
  const [picker, setPicker] = createSolidSignal(props.quickList === undefined || ed.stagedFile !== undefined ||
    !assetQuickListAllowed(ed.spec, ed.declaredType, ed.mergeableTypes))
  const [file, setFile] = createSolidSignal<File>()
  const [record, setRecord] = createSolidSignal(false)
  const accept = (): readonly string[] => {
    const value = ed.spec?.options['accept']
    return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : []
  }
  const kind = () => typeof ed.spec?.kind === 'string' && ed.spec.kind !== '' ? ed.spec.kind : mediaKindForAccept(accept())
  const [dismissBlocked, setDismissBlocked] = createSolidSignal(false)
  const fileSelectionAllowed = () => assetSelectionHoldsFile(kind(), ed.declaredType)
  const initialFiles = ed.spec?.selection !== true || (fileSelectionAllowed() && isAssetRef(ed.initial))
  const [browseFiles, setBrowseFiles] = createSolidSignal(initialFiles)
  const [filesVisited, setFilesVisited] = createSolidSignal(initialFiles)
  const [sourceVisited, setSourceVisited] = createSolidSignal(!initialFiles)
  let requestClose: (close: () => void) => void = (close) => close()
  const bindDismissBlocked = (blocked: () => boolean): void => {
    createEffect(() => setDismissBlocked(blocked()))
  }
  const message = useAppMessage()
  const typeLabel = useModelKindLabel('singular')
  const title = () => {
    if (props.title !== undefined) return props.title
    const fieldKind = kind()
    if (fieldKind?.startsWith('model/') === true) return message('assets.chooser.chooseModel', { type: typeWord(typeLabel(fieldKind)) })
    return message(`assets.chooser.choose.${assetPickerNoun(fieldKind)}${assetPickerMulti(ed) ? 'Many' : ''}`)
  }
  return <Show when={picker()} fallback={
    <AssetQuickList {...props.quickList!} state={ed} backend={props.backend()}
      close={props.close} commitValue={props.commitValue} commitPending={props.commitPending} commitError={props.commitError}
      browse={(recording) => { setRecord(recording === true); setPicker(true) }} add={(chosen) => {
        if (props.onFileImport !== undefined) {
          props.onFileImport(chosen)
          props.close()
        } else {
          setFile(chosen)
          setPicker(true)
        }
      }} />
  }>
    <ModalSurface title={title()} ariaLabel={title()} modalId="widget-asset" testId="widget-modal-surface"
      closeLabel={message('assets.chooser.close', { title: title() })} dismissBlocked={dismissBlocked()}
      onRequestClose={() => requestClose(props.close)}
      headerActions={<Show when={browseFiles()}><AssetChooserResetSpacing models={kind()?.startsWith('model/') === true}
        disabled={dismissBlocked() || props.commitPending()} /></Show>}
      {...(props.onBackdropPointerDown === undefined ? {} : { onBackdropPointerDown: props.onBackdropPointerDown })}>
      <Show when={props.commitError()}>{(error) => <ProductNotice tone="error" testId="widget-commit-error">{error()}</ProductNotice>}</Show>
      <div class="widget-commit-content" inert={props.commitPending()} aria-busy={props.commitPending()}>
      <Show when={filesVisited()}><div class="asset-editor-mode" hidden={!browseFiles()}>
        <Show when={ed.spec?.selection === true}>
          <ProductButton icon={ArrowLeft} onClick={() => { setSourceVisited(true); setBrowseFiles(false) }}>{message('assetSelection.back')}</ProductButton>
        </Show>
        <AssetFilePicker {...props} state={file() === undefined ? ed : { ...ed, stagedFile: file()! }}
          visible={browseFiles()}
          record={record()}
          commitImportedFile={file() !== undefined}
          setDismissBlocked={bindDismissBlocked}
          setRequestClose={(handler) => { requestClose = handler }}
        />
      </div></Show>
      <Show when={sourceVisited()}><div class="asset-editor-mode" hidden={browseFiles()}>
        <Show when={props.backend().connection} fallback={<ProductNotice tone="error">{message('assetSelection.nativeRequired')}</ProductNotice>}>
          {(connection) =>
          <AssetSelectionEditor
            connection={connection()}
            kind={kind()!} initial={ed.initial}
            authority={props.sourceAuthority} project={activeProjectId()}
            commit={props.commitValue} close={props.close}
            browseFiles={fileSelectionAllowed() ? () => { setFilesVisited(true); setBrowseFiles(true) } : undefined}
          />
          }
        </Show>
      </div></Show>
      </div>
    </ModalSurface>
  </Show>
}

export const AssetWidgetEditor: Component<WidgetEditorProps> = (props) => {
  const message = useAppMessage()
  const Implementation: Component<WidgetEditorImplementationProps> = (implementation) => {
    const ed = props.ed
    const backend = props.app.backendForTab(ed.tab)
    const openedTab = ed.tab
    const store = openedTab.store
    const document = store.doc
    const revision = store.revision
    const registry = props.app.registryForTab(openedTab)
    const current = (): boolean => props.app.backendForTab(ed.tab) === backend
    // Saving preview-driven node geometry does not change the picker's target.
    const unchanged = (): boolean => openedTab.store === store &&
      (store.doc === document && store.revision === revision || store.doc.view !== document.view &&
        Object.keys({ ...document, ...store.doc }).every((key) => key === 'view' || Reflect.get(store.doc, key) === Reflect.get(document, key))) &&
      (ed.tab === openedTab || props.app.liveTabContinuing(store) === ed.tab && tabDocumentUnchanged(openedTab, revision, ed.tab)) &&
      props.app.tabs.get().includes(ed.tab) &&
      current() && props.app.registryForTab(ed.tab) === registry
    const [backendTick, setBackendTick] = createSolidSignal(0)
    if (ed.spec?.selection === true) {
      setBackendTick(props.app.backendsTick.get())
      const unsubscribe = props.app.backendsTick.subscribe(setBackendTick)
      onCleanup(unsubscribe)
    }
    const sourceBackend = () => {
      backendTick()
      return props.app.backendForTab(ed.tab)
    }
    const downloadJobs = props.app.modelDownloads.modelDownloadJobsFor(backend)
    const bounds = visibleCanvas(props.boundary)
    const inRow = ed.inRow
    const quickList = inRow === undefined ? undefined : {
      current: unchanged,
      placement: () => rowPlacement({ rect: ed.rect, ...inRow }, props.viewport(), bounds(), { width: 0, height: 0 }),
      bounds, look: inRow.look,
      ...(inRow.handOff === undefined ? {} : { handOff: inRow.handOff }),
      ...(props.bindClickAway === undefined ? {} : { bindClickAway: props.bindClickAway }),
      focusRow: () => { if (ed.target.kind === 'input') props.focusRow?.(ed.target) },
      moveRow: (direction: 1 | -1) => { if (ed.target.kind === 'input') props.moveRow?.(ed.target, direction) },
    }
    if (ed.spec?.place === true) {
      return <ModalSurface title={message('assets.place.title')} modalId="widget-asset" onRequestClose={implementation.close}>
        <ImagePlacePicker connection={backend.connection} current={unchanged} initial={ed.initial}
          close={implementation.close} commit={(value) => { void implementation.commitValue(value) }} />
      </ModalSurface>
    }
    return <AssetPicker state={ed} backend={sourceBackend} current={current} unchanged={unchanged} videoPlayback={props.app.videoPlayback}
      {...(quickList === undefined ? {} : { quickList })}
      sourceAuthority={() => { backendTick(); return sourceBackend().scopedClient.remoteChoiceAuthority() }}
      downloadJobs={() => downloadJobs}
      {...(props.onAssetFileImport === undefined ? {} : { onFileImport: props.onAssetFileImport })}
      {...(props.onAssetBackdropPointerDown === undefined ? {} : { onBackdropPointerDown: props.onAssetBackdropPointerDown })}
      close={implementation.close} commitValue={implementation.commitValue}
      commitPending={implementation.commitPending} commitError={implementation.commitError} />
  }
  return <WidgetEditorController {...props} implementation={Implementation} />
}
