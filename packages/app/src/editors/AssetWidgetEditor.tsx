import { createEffect, createMemo, createSignal as createSolidSignal, createUniqueId, For, onCleanup, Show, untrack, type Component, type JSX } from 'solid-js'
import { assetMultiSelect, formatByteSize, rankSearch, type CollectionEntry, type CollectionPageRequest, type Json, type JsonObject } from '@dinkster/core'
import { copyText, ProductMenu, ProductModelList, ProductPanelMessage, ProductTextButton, type PageLoadError, type ProductModel, type ProductModelVersion } from '@dinkster/ui'
import type { AssetGuessCandidate } from '@dinkster/client'
import { failureMessage, pageLoadFailure } from '../request-failure.js'
import { FileImportError, nativeFileImportAvailable } from '../desktop-bridge.js'
import Check from 'lucide-solid/icons/check'
import ArrowLeft from 'lucide-solid/icons/arrow-left'
import Ellipsis from 'lucide-solid/icons/ellipsis'
import RotateCw from 'lucide-solid/icons/rotate-cw'
import X from 'lucide-solid/icons/x'
import { AssetBrowserNavigation } from '../asset-browser/AssetBrowserNavigation.js'
import { assetCollectionSource, assetEntryPickable, assetItemOf } from '../asset-browser/collection-adapter.js'
import { assetSourcesStatus, assetUploadPolicy, committableAssetRef, mediaKindForAccept, VIEW_PREFERENCE_KEY } from '../asset-browser/helpers.js'
import { importAssetFile } from '../asset-browser/import-file.js'
import { mountAssetSource, mountAssetSources } from '../asset-browser/mountAssetSource.js'
import { localAssetSource } from '../asset-browser/localAssetSource.js'
import { localMountScanAdapter } from '../asset-browser/local-mount-logical-model.js'
import { ingestLogicalModels } from '../asset-browser/logical-model-merge.js'
import type { LogicalModel, LogicalModelVariant } from '../asset-browser/logical-model.js'
import { logicalModelVariantName, modelVersionFile, modelVersionName, type LogicalModelPickDetail } from '../asset-browser/logical-model-collection-source.js'
import { AssetEntryContent, AssetEntryFallback } from '../asset-browser/presentation.js'
import { isModel3dMime, model3dMimeFor } from '../model3d-mime.js'
import { Model3dPosterImage } from '../Model3dPosterImage.js'
import { PreviewDownload } from '../PreviewDownload.js'
import { VideoPreview } from '../VideoPreview.js'
import type { VideoNodePreview } from '../video-preview.js'
import { AudioRecorder } from '../AudioRecorder.js'
import { AudioTransport } from '../AudioTransport.js'
import { ProductActionFooter, ProductNotice } from '../ProductForm.js'
import { ProductButton, ProductFileInput } from '../ProductControls.js'
import { ProductSelect } from '../ProductSelect.js'
import { ProductEmptyState } from '../ProductSurfaces.js'
import { AssetSelectionDetails, LogicalModelVariantFacts } from '../asset-browser/rail.js'
import type { AssetBrowserItem, AssetSourceAdapter } from '../asset-browser/types.js'
import { CollectionPanel, type CollectionPanelState } from '../CollectionPanel.js'
import { Icon } from '../Icon.js'
import { assetGuessCandidateToRef } from '../dialog-requests.js'
import { SearchInput, SearchState } from '../SearchSurface.js'
import { WidgetEditorController, type WidgetEditorImplementationProps, type WidgetEditorProps } from '../WidgetEditorController.js'
import { AssetSelectionEditor } from './AssetSelectionEditor.js'
import { ImagePlacePicker } from './ImagePlacePicker.js'
import { UploadDestination } from '../UploadDestination.js'
import { activeProjectId } from '../projects.js'
import { readUploadDestination, saveUploadDestination } from '../upload-destination.js'
import { FileName } from '../FileName.js'
import { ModalSurface } from '../ModalSurface.js'
import { useAppMessage, useModelKindLabel } from '../locale.js'
import { tabDocumentUnchanged } from '../widget-editor-anchor.js'
import { AssetQuickList, assetQuickListAllowed, type AssetQuickListProps } from './AssetQuickList.js'
import type { Backend } from '../app-state.js'
import type { WidgetEditorState } from '../WidgetEditorController.js'
import { rowPlacement, visibleCanvas } from './row-placement.js'

interface AssetRef extends JsonObject {
  readonly digest: string
  readonly name: string
  readonly size: number
  readonly mediaType: string
  readonly virtualPath: string
}

interface AssetPreview {
  readonly kind: 'image' | 'video' | 'audio' | 'model3d'
  readonly src: string
  readonly name: string
  readonly mime?: string
  /** The engine's exact facts for a picked video, which let the player step frames. */
  readonly facts?: Partial<Record<'width' | 'height' | 'frames' | 'fps' | 'duration', number>>
}

function AssetVideoPreview(props: {
  readonly preview: AssetPreview
  readonly onDimensions: (dimensions: { width: number; height: number }) => void
}) {
  const [preferences, setPreferences] = createSolidSignal({ autoplay: false, muted: false, loop: false })
  const media = (): VideoNodePreview => {
    const facts = props.preview.facts
    const fps = facts?.fps !== undefined && facts.fps > 0 ? facts.fps : undefined
    return {
      kind: 'video', src: props.preview.src, ...(props.preview.mime ? { mime: props.preview.mime } : {}),
      ...(fps === undefined ? {} : { videoInspection: {
        fps,
        ...(facts?.duration === undefined ? {} : { duration: facts.duration }),
        ...(facts?.width === undefined || facts.height === undefined ? {} : { width: facts.width, height: facts.height }),
        ...(facts?.frames === undefined ? {} : { frameCount: facts.frames, frameCountKind: 'exact' }),
        index: 0, count: 1, canSelectFrame: false,
        request: async () => ({ available: false, status: 406, reason: 'unadvertised-rendition', error: 'A picked file has no frame pictures' }),
        select: async () => { throw new Error('A picked file is one video') },
      } }),
    }
  }
  return <div class="asset-video-preview" data-testid="asset-video-preview">
    <VideoPreview media={media()}
      preferences={preferences()} onPreferences={setPreferences}
      onDimensions={(dimensions) => {
        if (dimensions.width > 0 && dimensions.height > 0) props.onDimensions(dimensions)
      }} />
  </div>
}

interface AssetPickerVocabulary {
  readonly singular: string
  readonly plural: string
  readonly titlePlural: string
}

const assetPickerNoun = (kind: string | undefined): string =>
  kind?.startsWith('model/') === true ? 'model'
    : kind === 'data/latent' ? 'latent'
      : kind === 'media/image' ? 'image'
        : kind === 'media/video' ? 'video'
          : kind === 'media/audio' ? 'audio' : 'file'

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

function assetPickerState(state: CollectionPanelState, vocabulary: AssetPickerVocabulary, noun: string) {
  const message = useAppMessage()
  if (state.kind === 'loading') return <SearchState kind="loading" title={`Loading ${vocabulary.plural}`} detail={`Searching ${state.sourceLabel}.`} />
  return <ProductEmptyState title={message(`assets.picker.${state.query ? 'noMatch' : 'empty'}.${noun}`)} />
}

export interface AssetFilePickerProps {
  readonly state: Pick<WidgetEditorState, 'spec' | 'declaredType' | 'mergeableTypes' | 'sourceFilename' | 'initial' | 'missingAssetDigest' | 'stagedFile'>
  readonly backend: () => Backend
  readonly uploadLimits?: Readonly<Record<string, number>> | null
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
}

export const AssetFilePicker: Component<AssetFilePickerProps> = (props) => {
  const message = useAppMessage()
  const ed = props.state
  const close = props.close
  const commitEditorValue = props.commitValue
  let live = true
  onCleanup(() => { live = false })
  const [assetPreview, setAssetPreview] = createSolidSignal<AssetPreview | undefined>(undefined)
  const [assetPreviewFailed, setAssetPreviewFailed] = createSolidSignal(false)
  const [assetPreviewReason, setAssetPreviewReason] = createSolidSignal<string>()
  /** Natural pixel size of the previewed media, measured on load; feeds the
   * caption under the preview. */
  const [assetPreviewDims, setAssetPreviewDims] = createSolidSignal<{ readonly width: number; readonly height: number } | undefined>(undefined)
  /** The browsed item behind the staged selection, when the pick came from
   * the collection browser: feeds the Details disclosure. Uploads and
   * reopened stored values have only an AssetRef, so this stays unset. */
  const [assetSelectedItem, setAssetSelectedItem] = createSolidSignal<AssetBrowserItem | undefined>(undefined)
  /** The model variant behind the staged selection, when the pick came
   * from the logical model picker: feeds the Details disclosure. */
  const [assetSelectedModel, setAssetSelectedModel] = createSolidSignal<LogicalModelPickDetail | undefined>(undefined)
  const [assetError, setAssetError] = createSolidSignal<string | undefined>(undefined)
  let assetScroll: HTMLDivElement | undefined
  createEffect(() => {
    if (assetError() === undefined) return
    queueMicrotask(() => {
      if (live) assetScroll?.querySelector('[data-testid="asset-error"]')?.scrollIntoView({ block: 'nearest' })
    })
  })
  const [assetUploading, setAssetUploading] = createSolidSignal(false)
  const uploadBackend = props.backend()
  const project = activeProjectId()
  let connectionChanged = false
  const [connected, setConnected] = createSolidSignal(uploadBackend.connection.status.get() === 'connected')
  const unsubscribeConnection = uploadBackend.connection.status.subscribe((status) => {
    connectionChanged = true
    setConnected(status === 'connected')
  })
  onCleanup(unsubscribeConnection)
  const pickerContextCurrent = (): boolean =>
    live && !connectionChanged && props.unchanged() && activeProjectId() === project
  const [destination, setDestination] = createSolidSignal(readUploadDestination(String(uploadBackend.id), project))
  const [destinationOpen, setDestinationOpen] = createSolidSignal(false)
  const [uploadedLocation, setUploadedLocation] = createSolidSignal('')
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
  // undefined = discovery not settled; [] = settled with nothing browsable.
  const [assetSources, setAssetSources] = createSolidSignal<readonly AssetSourceAdapter[] | undefined>(undefined)
  const [recursive, setRecursive] = createSolidSignal(true)
  const [sort, setSort] = createSolidSignal<NonNullable<CollectionPageRequest['sort']>>('newest')
  const [assetSourcesError, setAssetSourcesError] = createSolidSignal<string | undefined>(undefined)
  const [mountDiscoveryError, setMountDiscoveryError] = createSolidSignal<PageLoadError>()
  const [mountDiscoveryLoading, setMountDiscoveryLoading] = createSolidSignal(false)
  const [logicalModels, setLogicalModels] = createSolidSignal<readonly LogicalModel[] | undefined>(undefined)
  const [logicalModelsError, setLogicalModelsError] = createSolidSignal<string | undefined>(undefined)
  const [logicalModelsLoading, setLogicalModelsLoading] = createSolidSignal(false)
  const [modelQuery, setModelQuery] = createSolidSignal('')
  const modelResultsId = createUniqueId()
  const [modelFolder, setModelFolder] = createSolidSignal('')
  const [inspectedModel, setInspectedModel] = createSolidSignal<{ modelId: string; versionId: string }>()
  const unresolvedAsset = ed.spec?.selection !== true && typeof ed.initial === 'string' ? ed.initial : undefined
  const [assetMatchCandidates, setAssetMatchCandidates] = createSolidSignal<readonly AssetGuessCandidate[]>([])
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
  const assetVocabulary = (): AssetPickerVocabulary => {
    const singular = assetPickerNoun(assetBrowseKind())
    const plural = singular === 'audio' ? singular : `${singular}s`
    return { singular, plural, titlePlural: plural[0]!.toUpperCase() + plural.slice(1) }
  }
  // Multi-select (typed-assets pin (5)): the declared outer type gates it -
  // list<asset<T>> / list<ASSET> pick N descriptors committed as ONE
  // array value, and a scalar concrete T with a registered batch-merge
  // provider (mergeableTypes membership) picks N descriptors the engine
  // decodes-each-then-merges into ONE batched T. Every other declaration
  // stays single-select: a pick stages one descriptor and the footer Apply
  // commits it. asset<list<T>> stays single-select (decoder multi-ness).
  const assetMulti = ed.spec?.widgetType === 'ASSET' &&
    ed.declaredType !== undefined && assetMultiSelect(ed.declaredType, ed.mergeableTypes)
  const sourceUpload = ed.spec?.widgetType === 'ASSET' && ed.spec.allowUpload === true &&
    ed.sourceFilename !== undefined
  const uploadKind = ed.sourceFilename?.kind ?? assetBrowseKind()
  const classifiedMediaKind = ed.spec?.widgetType === 'ASSET' &&
    (uploadKind === 'media/image' || uploadKind === 'media/audio' || uploadKind === 'media/video')
    ? uploadKind
    : undefined
  const classifiedLatent = ed.spec?.widgetType === 'ASSET' && uploadKind === 'data/latent'
  const policy = assetUploadPolicy(uploadKind, props.uploadLimits)
  const [nativeImport, setNativeImport] = createSolidSignal<boolean>()
  void nativeFileImportAvailable(uploadBackend.baseUrl).then((available) => {
    if (pickerContextCurrent()) setNativeImport(available)
  })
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
      setAssetSelectedItem(undefined); setAssetSelectedModel(undefined); setInspectedModel(undefined); clearAssetPreview()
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
  const removeAssetSelection = (ref: AssetRef, index: number): void => {
    if (!sourceUpload) {
      void toggleAssetSelection(ref)
      return
    }
    void stageAssetSelection((current) => [...current.slice(0, index), ...current.slice(index + 1)])
  }
  /** Generic picks deduplicate; source lists preserve upload order and duplicates. */
  const addAssetSelection = (ref: AssetRef): Promise<boolean> =>
    stageAssetSelection((current) =>
      sourceUpload ? [...current, ref] : current.some((r) => sameAssetRef(r, ref)) ? current : [...current, ref],
    )
  let ownedAssetUrl: string | undefined
  let assetPreviewRequest = 0
  let assetPreviewAbort: AbortController | undefined
  const replaceAssetPreview = (preview: AssetPreview, ownedUrl?: string): void => {
    if (ownedAssetUrl !== undefined && ownedAssetUrl !== ownedUrl) URL.revokeObjectURL(ownedAssetUrl)
    ownedAssetUrl = ownedUrl
    setAssetPreviewFailed(false)
    setAssetPreviewReason(undefined)
    setAssetPreviewDims(undefined)
    setAssetPreview(preview)
  }
  /** Drop the staged preview: cancels any in-flight preview fetch and
   * releases the owned object URL. */
  const clearAssetPreview = (): void => {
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
    const model3dMime = model3dMimeFor(file.name, file.type)
    const kind = file.type.startsWith('image/')
      ? 'image'
      : file.type.startsWith('video/')
        ? 'video'
        : file.type.startsWith('audio/') ? 'audio'
        : model3dMime !== undefined ? 'model3d' : undefined
    if (kind === undefined) return
    assetPreviewRequest += 1
    assetPreviewAbort?.abort()
    const url = URL.createObjectURL(file)
    replaceAssetPreview({ kind, src: url, name: file.name, ...(model3dMime === undefined ? {} : { mime: model3dMime }) }, url)
  }
  const publishAssetRefPreview = async (ref: AssetRef): Promise<void> => {
    const kind = ref.mediaType.startsWith('image/')
      ? 'image'
      : ref.mediaType.startsWith('video/')
        ? 'video'
        : ref.mediaType.startsWith('audio/') ? 'audio'
        : isModel3dMime(ref.mediaType) ? 'model3d' : undefined
    if (kind === undefined) {
      clearAssetPreview()
      return
    }
    const backend = props.backend()
    if (backend.protocol !== 'dinkster') {
      clearAssetPreview()
      setAssetError('Asset previews require a native Dinkster backend')
      return
    }
    const request = ++assetPreviewRequest
    assetPreviewAbort?.abort()
    if (assetPreview()?.kind === 'audio') setAssetPreview(undefined)
    const abort = new AbortController()
    assetPreviewAbort = abort
    try {
      const [blob] = await Promise.all([
        backend.connection.fetchAssetBlob(ref.digest, abort.signal),
        kind === 'video' ? backend.fileFacts.ensure(ref.digest) : undefined,
      ])
      if (!live || request !== assetPreviewRequest || abort.signal.aborted ||
        props.backend() !== backend || activeProjectId() !== project) return
      if (blob === undefined) throw new Error(message('audioPreview.unavailable'))
      const url = URL.createObjectURL(new Blob([blob], { type: ref.mediaType }))
      const facts = kind === 'video' ? backend.fileFacts.read(ref.digest) : undefined
      replaceAssetPreview({ kind, src: url, name: ref.name,
        ...(kind === 'model3d' ? { mime: ref.mediaType } : {}),
        ...(facts === undefined ? {} : { facts }),
      }, url)
    } catch (error) {
      if (live && request === assetPreviewRequest) {
        clearAssetPreview()
        setAssetPreviewFailed(true)
        if (kind === 'audio') setAssetPreviewReason(failureMessage(error, error instanceof Error ? error.message : message('assets.picker.previewFailed')))
      }
    }
  }
  onCleanup(() => {
    assetPreviewAbort?.abort()
    if (ownedAssetUrl) URL.revokeObjectURL(ownedAssetUrl)
  })

  const usesLogicalModelSource = (): boolean => assetBrowseKind()?.startsWith('model/') === true
  let logicalModelLoad = 0
  let logicalModelAbort: AbortController | undefined
  onCleanup(() => logicalModelAbort?.abort())
  const loadLogicalModels = async (sources: readonly AssetSourceAdapter[]): Promise<void> => {
    const kind = assetBrowseKind()
    if (!usesLogicalModelSource() || kind === undefined) return
    const load = ++logicalModelLoad
    logicalModelAbort?.abort()
    const abort = new AbortController()
    logicalModelAbort = abort
    setLogicalModelsLoading(true)
    setLogicalModelsError(undefined)
    try {
      const sourceErrors = new Set<AssetSourceAdapter>()
      const scoped = modelFolder() === '' ? sources : sources.filter((source) => source.id === modelFolder())
      const localAdapter = await localMountScanAdapter(scoped, kind, assetAccept(), {
        signal: abort.signal,
        onSourceError: (_message, source) => sourceErrors.add(source),
      })
      const result = ingestLogicalModels([localAdapter])
      if (!live || load !== logicalModelLoad) return
      setLogicalModels(result.models)
      if (sourceErrors.size > 0 || result.diagnostics.length > 0) {
        const folders = scoped.filter((source) => source.id.startsWith('mount:'))
        const allFailed = sourceErrors.size === scoped.length ||
          (folders.length > 0 && folders.every((source) => sourceErrors.has(source)) && result.models.length === 0)
        setLogicalModelsError(allFailed || result.diagnostics.length > 0
          ? message('assets.picker.loadFailed')
          : message('assets.models.partialFailure', { folders: scoped.filter((source) => sourceErrors.has(source)).map((source) => source.label).join(', ') }))
      }
    } catch {
      if (live && load === logicalModelLoad) {
        setLogicalModels([])
        setLogicalModelsError(message('assets.picker.loadFailed'))
      }
    } finally {
      if (live && load === logicalModelLoad) setLogicalModelsLoading(false)
    }
  }

  let sourceRequest = 0
  const loadAssetSources = async (): Promise<void> => {
    if (mountDiscoveryLoading()) return
    const request = ++sourceRequest
    const backend = props.backend()
    if (backend.protocol !== 'dinkster') return
    const local = usesLogicalModelSource() ? [localAssetSource(backend.connection)] : []
    setMountDiscoveryLoading(true)
    try {
      const sources = await mountAssetSources(backend.connection, assetBrowseKind())
      if (!live || request !== sourceRequest || props.backend() !== backend || !props.current()) return
      const combined = [...local, ...sources]
      setAssetSources(combined)
      setMountDiscoveryError(undefined)
      void loadLogicalModels(combined)
    } catch (reason) {
      if (live && request === sourceRequest && props.backend() === backend && props.current()) {
        setAssetSources(local)
        setMountDiscoveryError(pageLoadFailure(reason, message('assets.picker.loadFailed')))
        void loadLogicalModels(local)
      }
    } finally {
      if (live && request === sourceRequest) setMountDiscoveryLoading(false)
    }
  }

  createEffect(() => {
    const online = connected()
    untrack(() => {
      sourceRequest++
      logicalModelLoad++
      logicalModelAbort?.abort()
      clearAssetPreview()
      setAssetSources(undefined)
      setMountDiscoveryError(undefined)
      setMountDiscoveryLoading(false)
      setLogicalModels(undefined)
      if (!online || ed.spec?.widgetType !== 'ASSET') return
      const backend = props.backend()
      if (backend.protocol !== 'dinkster') {
        setAssetSourcesError('Asset browsing requires a native Dinkster backend')
        return
      }
      const asset = assetSelection()[0]
      if (asset !== undefined && asset.digest !== ed.missingAssetDigest) void publishAssetRefPreview(asset)
      void loadAssetSources()
    })
  })

  /**
   * Upload one file and stage/commit it. Returns false when the batch must
   * stop: a validation or upload failure (its error must stay visible - a
   * later success would clear it) or an editor that closed mid-flight.
   * The CALLER owns the assetUploading flag so a multi-file batch stays
   * busy end to end instead of flickering between files.
   */
  const pickAsset = async (file: File, signal: AbortSignal): Promise<boolean> => {
    if (ed.spec?.widgetType !== 'ASSET') return false
    const backend = props.backend()
    if (backend.protocol !== 'dinkster') {
      setAssetError('Asset uploads require a native Dinkster backend')
      return false
    }
    if (!props.current()) return false
    setAssetError(undefined)
    publishLocalAssetPreview(file)
    const current = (): boolean => live && !signal.aborted &&
      props.backend() === backend && activeProjectId() === project
    try {
      const choice = destination()
      const result = await importAssetFile(file, {
        baseUrl: backend.baseUrl, connection: backend.connection, accept: assetAccept(), kind: uploadKind,
        policy, destination: choice, current, signal,
      })
      if (result === undefined) return false
      const { asset: ref, existing } = result
      if (!classifiedLatent || existing) {
        setUploadedLocation(`${existing ? 'Using existing file; no copy made. ' : ''}${backend.label}: ${ref.virtualPath}`)
        if (!existing) {
          try { saveUploadDestination(String(backend.id), project, choice) } catch { /* A successful import remains usable when preference storage is full. */ }
        }
      }
      // Uploads stage into the selection like browsed picks; the footer
      // Apply button commits. The local file preview is already showing.
      if (assetMulti) {
        if (!await addAssetSelection(ref)) return false
      } else {
        if (!await stageAssetSelection(() => [ref])) return false
      }
      setAssetSelectedItem(undefined)
      setAssetSelectedModel(undefined)
      return true
    } catch (error) {
      if (current()) {
        setAssetError(error instanceof FileImportError ? error.message : failureMessage(error))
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
          setDestination(readUploadDestination(String(uploadBackend.id), project))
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
    if (ed.spec?.widgetType !== 'ASSET' || ref === undefined) return
    setAssetSelectedItem(item)
    setAssetSelectedModel(undefined)
    pickAssetRef(ref)
  }

  /** Stage a pick into the selection panel; choosing it again clears it. */
  const pickAssetRef = (ref: AssetRef): void => {
    if (assetUploading()) return
    if (assetMulti) {
      void toggleAssetSelection(ref, () => {
        if (assetSelection().some((selected) => sameAssetRef(selected, ref))) void publishAssetRefPreview(ref)
      })
      return
    }
    void stageAssetSelection((current) => current.some((selected) => sameAssetRef(selected, ref)) ? [] : [ref], () => {
      if (assetSelection().length > 0) void publishAssetRefPreview(ref)
    })
  }

  const pickLogicalModelRef = (ref: AssetRef, detail: LogicalModelPickDetail): void => {
    if (assetUploading()) return
    setAssetSelectedItem(undefined)
    if (!assetMulti) {
      void stageAssetSelection((current) => current.some((selected) => selected.digest === ref.digest) ? [] : [ref], () => {
        setAssetSelectedModel(detail)
        void publishAssetRefPreview(ref)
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
    if (unresolvedAsset === undefined) return
    const backend = props.backend()
    if (backend.protocol !== 'dinkster') {
      setAssetMatchError('Retry matching requires a native Dinkster backend')
      return
    }
    setAssetMatchPending(true)
    setAssetMatchError(undefined)
    setAssetMatchCandidates([])
    try {
      const matches = await backend.connection.guessAssets([unresolvedAsset])
      if (!live) return
      setAssetMatchCandidates(matches.flatMap((match) =>
        match.candidates.filter((candidate) => assetGuessCandidateToRef(candidate) !== undefined),
      ))
    } catch (error) {
      if (live) setAssetMatchError(failureMessage(error))
    } finally {
      if (live) setAssetMatchPending(false)
    }
  }

  /** Details render only while their pick is still in the selection: a
   * removed chip or replaced pick must not leave stale facts behind. */
  const selectionDetailItem = (): AssetBrowserItem | undefined => {
    const item = assetSelectedItem()
    const selected = assetSelection()
    if (item?.digest !== undefined && selected.some((ref) => ref.digest === item.digest)) return item
    const ref = selected[0]
    if (ref === undefined || usesLogicalModelSource()) return undefined
    return { ...ref, id: ref.digest, source: { id: 'all-assets', label: message('assets.source.all') } }
  }
  const selectionDetailModel = (): LogicalModelPickDetail | undefined => {
    const detail = assetSelectedModel()
    const digest = detail?.variant.localRef?.digest
    const selection = assetSelection()
    if (digest !== undefined && selection.some((ref) => ref.digest === digest)) return detail
    const selectedDigests = new Set(selection.map((ref) => ref.digest))
    for (const model of logicalModels() ?? []) {
      const variant = model.variants.find((candidate) =>
        candidate.localRef !== undefined && selectedDigests.has(candidate.localRef.digest))
      if (variant !== undefined) return { modelName: model.displayName, aliases: model.aliases, variant }
    }
    return undefined
  }
  const pickMatchedAsset = (candidate: AssetGuessCandidate): void => {
    const ref = assetGuessCandidateToRef(candidate)
    if (ref === undefined) return
    setAssetSelectedItem(undefined)
    setAssetSelectedModel(undefined)
    pickAssetRef({ ...ref })
  }

  const abortAssetUploadAndClose = (): void => {
    assetUploadAbort?.abort()
    close()
  }

  // The asset picker is the common collection surface in pick mode: mount
  // adapters wrap into CollectionSources (asset items ride as opaque entry
  // refs), and the widget's MIME accept + semantic kind become the pick
  // predicate. Details render in the editor's own selection rail.
  const assetUrlOf = (): ((digest: string) => string) | undefined => {
    const backend = props.backend()
    return backend.protocol === 'dinkster' ? (digest) => backend.connection.assetUrl(digest) : undefined
  }
  const assetPanelSources = createMemo(() => {
    const adapters = assetSources() ?? []
    const assetUrl = assetUrlOf()

    const fixedKind = assetBrowseKind()
    if (usesLogicalModelSource()) return []
    if (adapters.length === 0) return []
    const connection = props.backend().connection
    return [mountAssetSource(connection, adapters.map((adapter) => adapter.id.slice('mount:'.length))), ...adapters].map((adapter) => ({
      ...assetCollectionSource(adapter, {
        ...(assetUrl !== undefined ? { assetUrl } : {}),
        ...(fixedKind !== undefined ? { fixedKind } : {}),
      }),
      label: adapter.id === 'all-mounts' ? message('assets.mounts.all') : adapter.label,
      filters: [],
    }))
  })
  const modelId = (model: LogicalModel): string => JSON.stringify([model.kind, model.logicalId])
  const modelKindLabel = useModelKindLabel('singular')
  const modelVersionId = (variant: LogicalModelVariant): string => JSON.stringify([variant.variantId, variant.digest ?? null])
  const modelRows = createMemo<readonly ProductModel[]>(() => rankSearch(modelQuery(), logicalModels() ?? [], (model) => [
    { text: model.displayName, weight: 3 },
    ...model.aliases.map((text) => ({ text, weight: 2 })),
    ...model.variants.map((variant) => ({ text: logicalModelVariantName(variant), weight: 3 })),
  ]).filter((model) => model.variants.length > 0).map((model) => ({
    id: modelId(model), name: model.displayName, kind: modelKindLabel(model.kind),
    versions: model.variants.map((variant): ProductModelVersion => ({
      id: modelVersionId(variant), name: modelVersionName(model, variant),
      state: variant.localRef !== undefined ? 'installed'
        : variant.availability === 'downloadable' ? 'not-downloaded'
          : variant.availability === 'resolving' ? 'checking' : 'unavailable',
      ...(variant.size !== undefined ? { size: formatByteSize(variant.size) } : {}),
      ...(variant.precision !== undefined ? { precision: variant.precision } : {}),
    })),
  })))
  const modelDetail = (id: string, versionId: string): LogicalModelPickDetail | undefined => {
    const model = logicalModels()?.find((candidate) => modelId(candidate) === id)
    const variant = model?.variants.find((candidate) => modelVersionId(candidate) === versionId)
    return model !== undefined && variant !== undefined
      ? { modelName: model.displayName, aliases: model.aliases, variant } : undefined
  }
  const inspectedModelDetail = (): LogicalModelPickDetail | undefined => {
    const keys = inspectedModel()
    return keys !== undefined ? modelDetail(keys.modelId, keys.versionId) : undefined
  }
  const selectedModelKeys = createMemo(() => (logicalModels() ?? []).flatMap((model) => model.variants
    .filter((variant) => variant.localRef !== undefined && assetSelection().some((ref) => ref.digest === variant.localRef?.digest))
    .map((variant) => ({ modelId: modelId(model), versionId: modelVersionId(variant) }))))
  const pickAssetEntry = (entry: CollectionEntry): void => {
    const item = assetItemOf(entry)
    if (item) pickBrowsedAsset(item)
  }
  // Reopening the editor shows the CURRENT asset(s) selected (rail
  // populated): digest is content identity; a stored virtualPath
  // additionally pins the exact row when the same bytes appear at several
  // paths. Uploaded assets store virtualPath '' and match by digest alone.
  // Multi-select matches against the LIVE selection so browse-side rows
  // reflect toggles made during this open.
  const matchesRef = (entry: CollectionEntry, current: AssetRef): boolean => {
    const item = assetItemOf(entry)
    return item?.digest === current.digest && (current.virtualPath === '' || item?.virtualPath === current.virtualPath)
  }
  const matchesCurrentAsset = (entry: CollectionEntry): boolean => {
    return assetSelection().some((ref) => matchesRef(entry, ref))
  }


  props.setDismissBlocked(assetUploading)
  props.setRequestClose((finish) => { assetUploadAbort?.abort(); finish() })
  const renderFooter = (summary?: () => JSX.Element, validFolder: () => boolean = () => true, available: () => boolean = connected, canUpload: () => boolean = available) => <ProductActionFooter
    status={<div class="asset-import-line">
      <Show when={available() && !usesLogicalModelSource()}>
        <Show when={canUpload()}>
        <ProductTextButton data-testid="asset-upload-trigger" ref={(element) => { assetUploadTrigger = element }}
          label={assetUploading() ? 'Uploading...' : message(nativeImport() || policy.maxBytes === undefined ? 'assets.quickList.add' : 'assets.quickList.upload')}
          disabled={assetUploading() || !validFolder()} onClick={() => assetUploadInput?.click()} />
        </Show>
        {summary?.()}
        <Show when={canUpload() && nativeImport() === false && policy.label}>{(label) => <span>{message('assets.quickList.limit', { size: label() })}</span>}</Show>
      </Show>
    </div>}>
    <ProductFileInput ref={(element) => { assetUploadInput = element }} multiple={assetMulti}
      accept={Array.isArray(ed.spec?.options['accept']) ? (ed.spec!.options['accept'] as string[]).join(',') : ''}
      disabled={assetUploading() || !available() || !canUpload() || usesLogicalModelSource() || !validFolder()}
      onCancel={() => { setDestination(readUploadDestination(String(uploadBackend.id), project)); restoreAssetUploadFocus() }}
      onChange={(event) => {
        const files = Array.from(event.currentTarget.files ?? [])
        event.currentTarget.value = ''
        uploadFiles(files)
      }} />
    <ProductButton onClick={abortAssetUploadAndClose}>Cancel</ProductButton>
    <Show when={assetSelection().length > 0 || hasInitialValue}>
    <ProductButton icon={Check} size="compact" variant="accent" data-testid="asset-apply" disabled={assetUploading()}
      onClick={() => {
        if (!pickerContextCurrent()) { setAssetError(message('widgetEditor.commitRefused')); return }
        const selection = assetSelection()
        if (!assetMulti) { commitEditorValue(selection[0] ?? null); return }
        const committed = usesLogicalModelSource()
          ? selection.filter((ref, index) => selection.findIndex((candidate) => candidate.digest === ref.digest) === index)
          : selection
        commitEditorValue(assetScalarMerge && committed.length === 0 ? null : [...committed])
      }}>
      {assetSelection().length === 0 ? message('assets.picker.useNone') : assetMulti
        ? `Use ${assetSelection().length} ${assetSelection().length === 1 ? assetVocabulary().singular : assetVocabulary().plural}`
        : `Use ${assetVocabulary().singular}`}
    </ProductButton>
    </Show>
  </ProductActionFooter>
  const destinationPicker = {
    get expanded() { return destinationOpen() },
    onToggle: () => setDestinationOpen((open) => !open),
    footer: renderFooter,
  }
  return (
    <>
          {/* Escape and outside dismissal refuse while an upload batch runs;
              explicit Cancel remains the recovery path and aborts the owned
              upload before closing. The host's window-capture dismissal runs
              before this body sees the event, so the refusal is advertised
              through data-dismiss-blocked. */}
          <div class="widget-editor asset-editor widget-modal-editor" classList={{ 'asset-file-picker': !usesLogicalModelSource() }} data-testid="asset-editor" data-dismiss-blocked={assetUploading() ? 'uploading' : undefined}
            onKeyDown={(event) => {
              if (event.key === 'Escape' && !event.defaultPrevented && destinationOpen()) {
                event.preventDefault(); event.stopPropagation(); setDestinationOpen(false)
                queueMicrotask(() => assetUploadTrigger?.parentElement?.querySelector<HTMLButtonElement>('[aria-expanded]')?.focus())
              }
            }}>
            <div class="asset-editor-scroll" ref={assetScroll}>
            <Show when={connected() && unresolvedAsset !== undefined}>
              <section class="asset-unresolved-import" data-testid="asset-unresolved-import" aria-label="Missing model resolution">
                <header class="asset-section-heading">
                  <div>
                    <span class="asset-section-eyebrow">Unresolved import</span>
                    <h3>Choose a local replacement</h3>
                  </div>
                  <ProductButton size="compact"
                    type="button"
                    data-testid="asset-retry-match"
                    disabled={assetMatchPending() || assetUploading()}
                    onClick={() => { void retryAssetMatch() }}
                  >
                    <Icon icon={RotateCw} /> {assetMatchPending() ? 'Matching...' : 'Retry matching'}
                  </ProductButton>
                </header>
                <p>The imported reference is not available. Select an exact local asset below.</p>
                <dl class="widget-modal-metadata">
                  <dt>Requested</dt><dd>{unresolvedAsset}</dd>
                  <dt>File name</dt><dd>{unresolvedAssetBasename(unresolvedAsset!)}</dd>
                  <dt>Expected kind</dt><dd>{assetKind() ?? 'unspecified'}</dd>
                  <dt>Accepted types</dt><dd>{assetAccept().length > 0 ? assetAccept().join(', ') : 'unspecified'}</dd>
                </dl>
                <Show when={assetMatchError()}>{(message) => (
                  <ProductNotice tone="error" testId="asset-match-error">{message()}</ProductNotice>
                )}</Show>
                <Show when={!assetMatchPending() && assetMatchCandidates().length === 0 && assetMatchError() === undefined}>
                  <SearchState kind="empty" title="No exact local matches" detail="Retry matching or search the assets below." />
                </Show>
                <div class="asset-match-candidates">
                  <For each={assetMatchCandidates()}>
                    {(candidate) => (
                      <ProductButton size="compact" type="button" data-testid="asset-match-candidate" disabled={assetUploading()} onClick={() => pickMatchedAsset(candidate)}>
                        <span class="asset-match-candidate-copy">
                          <strong>{candidate.name}</strong>
                          <span>{candidate.virtualPath}</span>
                        </span>
                        <span class="asset-match-candidate-size">{formatByteSize(candidate.size!)}</span>
                        <code data-tooltip-label={candidate.digest} data-tooltip-visible-label>{candidate.digest}</code>
                      </ProductButton>
                    )}
                  </For>
                </div>
                <ProductNotice tone="info" testId="asset-not-on-disk">{message('assets.logicalModel.notOnDisk')}</ProductNotice>
              </section>
            </Show>
            <Show when={connected() && assetError()}>{(message) => <ProductNotice tone="error" testId="asset-error">{message()}</ProductNotice>}</Show>
            <div class="asset-editor-body" data-connected={connected()} ref={(element) => {
              let frame = 0
              const resize = () => {
                const card = element.querySelector<HTMLElement>('.asset-selection-summary')
                if (card === null) {
                  element.dataset.pictureBudget = 'false'
                  element.dataset.scrollBody = 'false'
                  return
                }
                const header = card.querySelector<HTMLElement>('.asset-section-heading')!
                const content = card.querySelector<HTMLElement>('.asset-selection-content')!
                const browse = element.querySelector<HTMLElement>('.asset-browser-section')!
                observer.observe(header)
                for (const child of content.children) observer.observe(child)
                const list = browse.querySelector<HTMLElement>('.collection-items')
                const picture = content.querySelector<HTMLImageElement>('img.asset-preview')
                const rows = [...(list?.querySelectorAll<HTMLElement>('.collection-entry') ?? [])]
                const narrowPicture = window.innerWidth < 560 && card.dataset.hasSelection === 'true' && picture !== null && rows.length > 0
                element.dataset.pictureBudget = String(narrowPicture)
                if (narrowPicture) {
                  const first = rows[0]!.getBoundingClientRect()
                  const visibleRows = list!.classList.contains('grid')
                    ? rows.filter((row) => Math.abs(row.getBoundingClientRect().top - first.top) < 1)
                    : rows.slice(0, 3)
                  const rowHeight = Math.max(...visibleRows.map((row) => row.getBoundingClientRect().bottom)) - first.top
                  const minimumBrowse = browse.offsetHeight - list!.clientHeight + Math.ceil(rowHeight) +
                    parseFloat(getComputedStyle(list!).paddingBottom)
                  const cardStyle = getComputedStyle(card)
                  const contentStyle = getComputedStyle(content)
                  const facts = [...content.children].filter((child) => child !== picture && getComputedStyle(child).display !== 'none') as HTMLElement[]
                  const cardWithoutPicture = header.offsetHeight + facts.reduce((sum, child) => sum + child.offsetHeight, 0) +
                    Math.max(0, facts.length - 1) * parseFloat(contentStyle.rowGap) +
                    (['paddingTop', 'paddingBottom', 'borderTopWidth', 'borderBottomWidth', 'rowGap'] as const)
                      .reduce((sum, key) => sum + parseFloat(cardStyle[key]), 0)
                  const scrollStyle = getComputedStyle(assetScroll!)
                  const siblings = [...assetScroll!.children].filter((child) => child !== element && getComputedStyle(child).display !== 'none') as HTMLElement[]
                  const available = assetScroll!.clientHeight - parseFloat(scrollStyle.paddingTop) - parseFloat(scrollStyle.paddingBottom) -
                    siblings.reduce((sum, child) => sum + child.offsetHeight + parseFloat(scrollStyle.rowGap), 0)
                  const pictureRoom = available - minimumBrowse - cardWithoutPicture - parseFloat(getComputedStyle(element).rowGap) - parseFloat(contentStyle.rowGap)
                  element.style.setProperty('--asset-browse-minimum', `${minimumBrowse}px`)
                  element.style.setProperty('--asset-preview-maximum', `${Math.max(96, Math.min(140, pictureRoom))}px`)
                  element.dataset.hidePicture = String(pictureRoom < 96)
                  element.dataset.scrollBody = String(available < minimumBrowse + cardWithoutPicture + parseFloat(getComputedStyle(element).rowGap))
                  return
                }
                const style = getComputedStyle(card)
                const minimumCard = header.offsetHeight + parseFloat(getComputedStyle(content).minHeight) +
                  (['paddingTop', 'paddingBottom', 'borderTopWidth', 'borderBottomWidth', 'rowGap'] as const)
                    .reduce((total, key) => total + parseFloat(style[key]), 0)
                const minimumBody = minimumCard + parseFloat(getComputedStyle(browse).minHeight) + parseFloat(getComputedStyle(element).rowGap)
                const scrollStyle = getComputedStyle(assetScroll!)
                const available = assetScroll!.clientHeight - parseFloat(scrollStyle.paddingTop) - parseFloat(scrollStyle.paddingBottom)
                element.dataset.scrollBody = String(window.innerWidth < 560 && card.dataset.hasSelection === 'true' && available < minimumBody)
              }
              const schedule = () => { cancelAnimationFrame(frame); frame = requestAnimationFrame(resize) }
              const observer = new ResizeObserver(schedule)
              const mutations = new MutationObserver(schedule)
              mutations.observe(element, { childList: true, subtree: true, attributes: true, attributeFilter: ['class', 'data-has-selection'] })
              observer.observe(assetScroll!)
              observer.observe(element)
              onCleanup(() => { observer.disconnect(); mutations.disconnect(); cancelAnimationFrame(frame) })
            }}>
            <section class="asset-browser-section" aria-label={assetVocabulary().titlePlural}>
              <Show when={connected()} fallback={<ProductEmptyState title={message('choiceList.backendOffline')} />}>
              <Show when={assetSourcesError()}>{(message) => <ProductPanelMessage tone="error" message={message()} />}</Show>
              <Show when={mountDiscoveryError()}>{(failure) => <ProductPanelMessage tone="error" message={failure().message}
                action={failure().retryable ? <ProductTextButton label={message('common.tryAgain')} disabled={mountDiscoveryLoading()} onClick={() => void loadAssetSources()} /> : undefined} />}</Show>
              <Show when={assetSourcesStatus(assetSources(), assetSourcesError()) === 'loading'}>
                <SearchState kind="loading" title={`Loading ${assetVocabulary().singular} sources`} detail="Discovering readable mounts on this backend." />
              </Show>
              <Show when={!mountDiscoveryError() && assetSourcesStatus(assetSources(), assetSourcesError()) === 'empty'}>
                <ProductEmptyState title={message(usesLogicalModelSource() ? 'assets.picker.noModelFolders' : 'assets.picker.noFolders')} />
              </Show>
              <Show when={assetSourcesStatus(assetSources(), assetSourcesError()) === 'ready'}>
                <Show when={!usesLogicalModelSource() || logicalModels() !== undefined} fallback={
                  <Show when={logicalModelsLoading()}>
                    <SearchState kind="loading" title="Loading models" detail="Grouping variants from available sources." />
                  </Show>
                }>
                  <Show when={usesLogicalModelSource()} fallback={<CollectionPanel
                    variant="select"
                    errorMessage={message('assets.picker.loadFailed')}
                    sources={assetPanelSources()}
                    pageSize={60}
                    pagination="scroll"
                    recursive={recursive()}
                    sort={sort()}
                    navigation={({ selectedId, select, folder, navigate, mode, setMode, firstLoadFailed }) =>
                        <AssetBrowserNavigation sources={assetPanelSources()} selectedId={selectedId()} select={select}
                          folder={folder()} navigate={navigate} recursive={recursive()} setRecursive={setRecursive}
                          mode={mode()} setMode={setMode} firstLoadFailed={firstLoadFailed()} />}
                    entryContent={(entry) => <AssetEntryContent entry={entry()} />}
                    toolbarActions={() => <ProductSelect testId="asset-sort-select"
                      ariaLabel={message('assets.order.label')} selectedId={sort()}
                      options={(['newest', 'name', 'path'] as const).map((value) => ({ id: value, label: message(`assets.order.${value}`), value }))}
                      onSelect={(option) => setSort(option.value)} />}
                    pick={{
                      pickable: assetEntryPickable(assetAccept(), assetBrowseKind()),
                      onPick: pickAssetEntry,
                      selected: matchesCurrentAsset,
                      multi: assetMulti,
                    }}
                    initialSelection={matchesCurrentAsset}
                    modeKey={VIEW_PREFERENCE_KEY}
                    defaultMode={assetBrowseKind() === 'media/audio' ? 'list' : assetBrowseKind()?.startsWith('media/') === true ? 'grid' : 'list'}
                    searchPriority="primary"
                    searchLabel={`Search ${assetVocabulary().plural}`}
                    searchPlaceholder={`Search ${assetVocabulary().plural}`}
                    renderState={(state) => mountDiscoveryError() && (state.kind === 'empty' || state.kind === 'no-match')
                      ? <></> : assetPickerState(state, assetVocabulary(), assetPickerNoun(assetBrowseKind()))}
                    entryFallback={(entry) => <AssetEntryFallback entry={entry} />}
                  />}>
                    <div class="model-search-row">
                      <SearchInput value={modelQuery()} placeholder={message('assets.models.search')} ariaLabel={message('assets.models.search')}
                        controls={modelResultsId} describedBy="" busy={logicalModelsLoading()} variant="toolbar"
                        onClear={() => setModelQuery('')} onInput={(event) => setModelQuery(event.currentTarget.value)} onKeyDown={() => {}} />
                      <ProductTextButton data-testid="logical-model-refresh" icon={RotateCw} label={message('assets.models.refresh')}
                        disabled={logicalModelsLoading()} onClick={() => { void loadLogicalModels(assetSources() ?? []) }} />
                    </div>
                    <ProductSelect testId="asset-model-folder" ariaLabel={message('assets.models.folder')} selectedId={modelFolder()}
                      options={[
                        { id: '', value: '', label: message('assets.models.allFolders') },
                        ...(assetSources() ?? []).filter((source) => source.id.startsWith('mount:'))
                          .map((source) => ({ id: source.id, value: source.id, label: source.label })),
                      ]}
                      onSelect={(option) => {
                        setModelFolder(option.value)
                        setLogicalModels(undefined)
                        setInspectedModel(undefined)
                        void loadLogicalModels(assetSources() ?? [])
                      }} />
                    <div id={modelResultsId}>
                    <Show when={!mountDiscoveryError() ? logicalModelsError() : undefined}>{(failure) => <ProductPanelMessage tone="error" message={failure()} action={
                      <ProductTextButton label={message('common.tryAgain')} disabled={logicalModelsLoading()} onClick={() => { void loadLogicalModels(assetSources() ?? []) }} />
                    } />}</Show>
                    <ProductModelList label={message('assets.models.title')} models={modelRows()} selected={selectedModelKeys()} inlineDetails={false}
                      onSelect={(modelId, versionId) => setInspectedModel({ modelId, versionId })}
                      onChoose={(id, versionId) => {
                        const detail = modelDetail(id, versionId)
                        if (detail?.variant.localRef !== undefined) pickLogicalModelRef(detail.variant.localRef, detail)
                      }} />
                    <Show when={modelRows().length === 0 && !logicalModelsLoading() && !logicalModelsError() && !mountDiscoveryError()}>
                      <ProductEmptyState title={message(modelQuery().trim() ? 'library.models.noMatch' : 'assets.picker.noModelFolders')} />
                    </Show>
                    </div>
                  </Show>
                </Show>
              </Show>
              </Show>
            </section>
            <Show when={connected()}>
            <section class="asset-selection-summary" data-testid="asset-selection-summary" aria-label="Selection" data-has-selection={assetSelection().length > 0} data-inspecting-model={inspectedModelDetail() !== undefined}>
              <header class="asset-section-heading">
                <div>
                  <h3>{assetMulti && assetSelection().length > 0
                    ? `${assetSelection().length} selected`
                    : <Show when={inspectedModelDetail()} fallback={<Show when={assetSelection()[0]} fallback={message('assets.selection.empty.title')}>{(ref) => <Show when={usesLogicalModelSource()} fallback={<FileName value={ref().name} />}>{ref().name}</Show>}</Show>}>{(detail) => detail().modelName}</Show>}</h3>
                  <Show when={usesLogicalModelSource() && !assetMulti ? (inspectedModelDetail() ? inspectedModelDetail()!.variant.size : assetSelection()[0]?.size) : undefined}>
                    {(size) => <span class="dinkster-metadata">{formatByteSize(size())}</span>}
                  </Show>
                </div>
                <Show when={!usesLogicalModelSource() && !assetMulti ? assetSelection()[0]?.size : undefined}>
                  {(size) => <span>{formatByteSize(size())}</span>}
                </Show>
                <Show when={inspectedModelDetail() ?? selectionDetailModel()}>{(detail) => <ProductMenu
                  icon={Ellipsis} iconOnly fill="quiet" label={message('library.detail.actions')}
                  items={[{ label: message('library.detail.copy'), onSelect: () => {
                    const current = detail()
                    void copyText([
                      `${message('assets.fact.name')}: ${current.modelName}`,
                      `${message('library.models.file')}: ${modelVersionFile(current.variant) || message('assets.logicalModel.notDownloaded')}`,
                      `${message('library.models.folder')}: ${[...new Set(current.variant.providers.map((provider) => provider.label))].join(', ')}`,
                      `${message('assets.fact.digest')}: ${current.variant.digest ?? ''}`,
                    ].join('\n'))
                  } }]}
                />}</Show>
              </header>
              <div class="asset-selection-content">
              <Show when={assetPreviewFailed() && !assetPreview()}>
                <ProductPanelMessage tone="error" message={assetPreviewReason() ?? message('assets.picker.previewFailed')} />
              </Show>
              <Show when={assetPreview()}>
                {(preview) => (
                  <Show when={preview().kind === 'audio' ? preview() : undefined} keyed fallback={
                  <Show when={preview().kind !== 'model3d'} fallback={
                    <Model3dPosterImage src={preview().src} name={preview().name} mime={preview().mime} />
                  }>
                  <Show when={preview().kind === 'video'} fallback={
                    <Show when={!assetPreviewFailed()} fallback={
                      <div class="asset-preview asset-preview-fallback" data-testid="asset-image-fallback" role="status">
                        <span>Image preview unavailable.</span>
                        <PreviewDownload class="" download={preview()} label="Open or download image" />
                      </div>
                    }>
                      <img
                        class="asset-preview"
                        src={preview().src}
                        alt="Asset preview"
                        onError={() => setAssetPreviewFailed(true)}
                        onLoad={(event) => {
                          const { naturalWidth, naturalHeight } = event.currentTarget
                          if (naturalWidth > 0 && naturalHeight > 0) setAssetPreviewDims({ width: naturalWidth, height: naturalHeight })
                        }}
                      />
                    </Show>
                  }>
                    <AssetVideoPreview
                      preview={preview()}
                      onDimensions={setAssetPreviewDims}
                    />
                  </Show>
                  </Show>
                  }>
                    {(audio) => <Show when={props.visible !== false}><AudioTransport media={{ kind: 'audio', src: audio.src }} decodeWaveform /></Show>}
                  </Show>
                )}
              </Show>
              <Show when={!assetPreviewFailed() ? assetPreviewDims() : undefined}>
                {(dims) => (
                  <div class="asset-preview-caption" data-testid="asset-preview-caption">{dims().width} x {dims().height}</div>
                )}
              </Show>
              <Show when={assetMulti}>
                <div class="asset-multi-selection" data-testid="asset-multi-selection">
                  <For each={assetSelection()}>
                    {(ref, index) => (
                      <span class="asset-chip" data-testid="asset-chip">
                        <FileName value={ref.name} />
                        <button
                          type="button"
                          class="asset-chip-remove"
                          aria-label={`Remove ${ref.name}`}
                          onClick={() => removeAssetSelection(ref, index())}
                        >
                          <Icon icon={X} />
                        </button>
                      </span>
                    )}
                  </For>
                </div>
              </Show>
              <Show when={selectionDetailItem()} keyed>
                {(item) => <AssetSelectionDetails item={item} dimensions={assetPreviewDims()} adapters={assetSources() ?? []} backendId={String(props.backend().id)} />}
              </Show>
              <Show when={inspectedModelDetail() ?? selectionDetailModel()} keyed>
                {(detail) => <LogicalModelVariantFacts detail={detail} />}
              </Show>
              </div>
            </section>
            </Show>
            </div>
            <Show when={connected() && classifiedMediaKind === 'media/audio' && ed.spec?.allowUpload === true}>
              <AudioRecorder disabled={assetUploading()} onSave={async (file) => {
                const abort = new AbortController()
                assetUploadAbort = abort
                setAssetUploading(true)
                try { return await pickAsset(file, abort.signal) }
                finally {
                  if (assetUploadAbort === abort) assetUploadAbort = undefined
                  if (live) {
                    setAssetUploading(false)
                    setDestination(readUploadDestination(String(uploadBackend.id), project))
                  }
                }
              }} />
            </Show>
            <Show when={connected() && uploadedLocation()}><ProductNotice tone="status">{uploadedLocation()}</ProductNotice></Show>
            </div>
            <Show when={connected() && !classifiedLatent && !usesLogicalModelSource() && uploadBackend.protocol === 'dinkster' ? uploadBackend : undefined}
              keyed fallback={renderFooter()}>
              {(backend) => <UploadDestination connection={backend.connection} machine={backend.label} value={destination()}
                disabled={assetUploading()} onChange={setDestination} picker={destinationPicker} />}
            </Show>
          </div>

    </>
  )
}

export interface AssetPickerProps extends Omit<AssetFilePickerProps,
  'state' | 'setDismissBlocked' | 'setRequestClose' | 'commitImportedFile'> {
  readonly title?: string
  readonly state: AssetFilePickerProps['state'] & Pick<WidgetEditorState, 'label'>
  readonly quickList?: Omit<AssetQuickListProps,
    'state' | 'backend' | 'uploadLimits' | 'close' | 'commitValue' | 'commitPending' | 'commitError' | 'browse' | 'add'>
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
  const accept = (): readonly string[] => {
    const value = ed.spec?.options['accept']
    return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : []
  }
  const kind = () => typeof ed.spec?.kind === 'string' && ed.spec.kind !== '' ? ed.spec.kind : mediaKindForAccept(accept())
  const [dismissBlocked, setDismissBlocked] = createSolidSignal(false)
  const fileSelectionAllowed = () => kind() === 'model/vae' && ed.declaredType?.kind === 'union' &&
    ed.declaredType.names.includes('ASSET')
  const initialFiles = ed.spec?.selection !== true || (fileSelectionAllowed() && isAssetRef(ed.initial))
  const [browseFiles, setBrowseFiles] = createSolidSignal(initialFiles)
  const [filesVisited, setFilesVisited] = createSolidSignal(initialFiles)
  const [sourceVisited, setSourceVisited] = createSolidSignal(!initialFiles)
  let requestClose: (close: () => void) => void = (close) => close()
  const bindDismissBlocked = (blocked: () => boolean): void => {
    createEffect(() => setDismissBlocked(blocked()))
  }
  const title = () => props.title ?? `Choose ${assetPickerNoun(kind())}`
  return <Show when={picker()} fallback={
    <AssetQuickList {...props.quickList!} state={ed} backend={props.backend()}
      {...(props.uploadLimits === undefined ? {} : { uploadLimits: props.uploadLimits })}
      close={props.close} commitValue={props.commitValue} commitPending={props.commitPending} commitError={props.commitError}
      browse={() => setPicker(true)} add={(chosen) => {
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
      closeLabel={`Close ${title()}`} dismissBlocked={dismissBlocked()}
      onRequestClose={() => requestClose(props.close)}
      {...(props.onBackdropPointerDown === undefined ? {} : { onBackdropPointerDown: props.onBackdropPointerDown })}>
      <Show when={props.commitError()}>{(error) => <ProductNotice tone="error" testId="widget-commit-error">{error()}</ProductNotice>}</Show>
      <div class="widget-commit-content" inert={props.commitPending()} aria-busy={props.commitPending()}>
      <Show when={filesVisited()}><div class="asset-editor-mode" hidden={!browseFiles()}>
        <Show when={ed.spec?.selection === true}>
          <ProductButton icon={ArrowLeft} onClick={() => { setSourceVisited(true); setBrowseFiles(false) }}>Back to source options</ProductButton>
        </Show>
        <AssetFilePicker {...props} state={file() === undefined ? ed : { ...ed, stagedFile: file()! }}
          visible={browseFiles()}
          commitImportedFile={file() !== undefined}
          setDismissBlocked={bindDismissBlocked}
          setRequestClose={(handler) => { requestClose = handler }}
        />
      </div></Show>
      <Show when={sourceVisited()}><div class="asset-editor-mode" hidden={browseFiles()}>
        <Show when={props.backend().connection} fallback={<ProductNotice tone="error">Source selections require a native Dinkster backend.</ProductNotice>}>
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
    const unchanged = (): boolean => openedTab.store === store && store.doc === document && store.revision === revision &&
      (ed.tab === openedTab || props.app.liveTabContinuing(store) === ed.tab) &&
      tabDocumentUnchanged(openedTab, revision, ed.tab) && props.app.tabs.get().includes(ed.tab) &&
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
      return <ModalSurface title={message('assets.place.title')} modalId="image-place" onRequestClose={implementation.close}>
        <ImagePlacePicker connection={backend.connection} current={unchanged} initial={ed.initial}
          close={implementation.close} commit={(value) => { void implementation.commitValue(value) }} />
      </ModalSurface>
    }
    return <AssetPicker state={ed} backend={sourceBackend} current={current} unchanged={unchanged}
      {...(registry?.uploadLimits === undefined ? {} : { uploadLimits: registry.uploadLimits })}
      {...(quickList === undefined ? {} : { quickList })}
      sourceAuthority={() => { backendTick(); return sourceBackend().scopedClient.remoteChoiceAuthority() }}
      {...(props.onAssetFileImport === undefined ? {} : { onFileImport: props.onAssetFileImport })}
      {...(props.onAssetBackdropPointerDown === undefined ? {} : { onBackdropPointerDown: props.onAssetBackdropPointerDown })}
      close={implementation.close} commitValue={implementation.commitValue}
      commitPending={implementation.commitPending} commitError={implementation.commitError} />
  }
  return <WidgetEditorController {...props} implementation={Implementation} />
}
