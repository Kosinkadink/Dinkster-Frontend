import { formatMediaDimensions } from '../media-dimensions.js'
/**
 * The Assets Info popup and picker disclosure share facts and opt-in inspection.
 *
 * Each caller keys the disclosure on the selected content and scope, so cleanup prevents
 * a slow inspection from attaching one asset's metadata or failure to the
 * next selection.
 */

import { createEffect, createMemo, createSignal, For, onCleanup, onMount, Show, type JSX } from 'solid-js'
import EyeOff from 'lucide-solid/icons/eye-off'
import { MediaInfo } from '../MediaInfo.js'
import { menuKey, PlayerMenu } from '../PreviewMenu.js'
import Undo2 from 'lucide-solid/icons/undo-2'
import { formatByteSize, t, type CollectionEntry } from '@dinkster/core'
import type { DinksterConnection } from '@dinkster/client'
import { useAsset } from '../asset-view.js'
import { productGeometry, ProductDisclosure, ProductErrorBanner, ProductLoading, ProductPath, ProductToast, type ProductToastNotification } from '@dinkster/ui'
import { safeLocalStorage } from '../collections.js'
import { ShellResizeHandle } from '../ShellChrome.js'
import { AssetFileLocation } from '../AssetFileLocation.js'
import { AudioTransport } from '../AudioTransport.js'
import { AssetImage } from './asset-picture.js'
import { FileName } from '../FileName.js'
import type { FileFacts } from '../file-facts.js'
import { useContext } from 'solid-js'
import { AssetMotion, MediaFacts, mediaFormat, type OriginalFacts } from '../AssetMedia.js'
import { createAssetAudioPreferences } from '../media-audio-preferences.js'
import { activeProjectId } from '../projects.js'
import { ProductButton } from '../ProductControls.js'
import { ProductEmptyState } from '../ProductSurfaces.js'
import { useAppMessage } from '../locale.js'
import { useSignal } from '../solid-adapter.js'
import type { AssetBrowserItem, AssetSourceAdapter } from './types.js'
import { isBrowserPreviewable } from './helpers.js'
import { inspectAssetMetadata, METADATA_INSPECTION_UNSUPPORTED } from './metadata.js'
import { assetEntryKindOf, assetItemOf, assetKindOf, assetKindLabel } from './collection-adapter.js'
import { AssetModifiedTime } from './presentation.js'

const PREVIEW_HEIGHT_KEY = 'dinkster.assetsPanel.previewHeight.v1'
const PREVIEW_MIN_HEIGHT = 180
const PREVIEW_DEFAULT_HEIGHT = 300
const BROWSE_MIN_HEIGHT = 96

function storedPreviewHeight(): number {
  try {
    const value = Number(safeLocalStorage()?.getItem(PREVIEW_HEIGHT_KEY))
    if (Number.isFinite(value) && value >= PREVIEW_MIN_HEIGHT) return value
  } catch { /* Keep the default when browser storage is unavailable. */ }
  return PREVIEW_DEFAULT_HEIGHT
}
const [previewHeight, setPreviewHeight] = createSignal(storedPreviewHeight())

/** The bottom selection owns its space before any asset request resolves. */
export function AssetSelectionArea(props: { readonly children: JSX.Element }) {
  const message = useAppMessage()
  let element!: HTMLDivElement
  let stopDrag: (() => void) | undefined
  const [available, setAvailable] = createSignal(PREVIEW_DEFAULT_HEIGHT + BROWSE_MIN_HEIGHT)
  const maximum = () => Math.max(0, Math.floor(available() - BROWSE_MIN_HEIGHT))
  const minimum = () => Math.min(PREVIEW_MIN_HEIGHT, maximum())
  // A window clamp never writes the saved preference.
  const height = () => Math.min(previewHeight(), maximum())
  const resize = (value: number) => {
    if (maximum() <= PREVIEW_MIN_HEIGHT) return
    setPreviewHeight(Math.max(PREVIEW_MIN_HEIGHT, Math.min(maximum(), Math.round(value))))
  }
  const save = () => {
    try { safeLocalStorage()?.setItem(PREVIEW_HEIGHT_KEY, String(previewHeight())) } catch { /* Keep the height for this session. */ }
  }
  const beginDrag = (down: PointerEvent) => {
    down.preventDefault()
    stopDrag?.()
    const start = height()
    const preferred = previewHeight()
    const move = (event: PointerEvent) => {
      if (event.pointerId === down.pointerId) resize(start + down.clientY - event.clientY)
    }
    const dispose = () => {
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', up)
      window.removeEventListener('pointercancel', cancel)
      window.removeEventListener('lostpointercapture', cancel, true)
      stopDrag = undefined
    }
    const up = (event: PointerEvent) => { if (event.pointerId === down.pointerId) { dispose(); save() } }
    const cancel = (event: PointerEvent) => { if (event.pointerId === down.pointerId) { dispose(); setPreviewHeight(preferred) } }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up)
    window.addEventListener('pointercancel', cancel)
    window.addEventListener('lostpointercapture', cancel, true)
    stopDrag = dispose
  }
  onMount(() => {
    const parent = element.parentElement!
    setAvailable(parent.clientHeight)
    const observer = new ResizeObserver(([entry]) => { if (entry) setAvailable(entry.contentRect.height) })
    observer.observe(parent)
    onCleanup(() => observer.disconnect())
  })
  onCleanup(() => stopDrag?.())
  return <div ref={element} class="asset-selection-area" use:productGeometry={{ height: `${height()}px` }}>
    <ShellResizeHandle region="bottom" label={message('common.resize', { label: message('assets.selection.title') })}
      testId="asset-selection-resize" value={height()} min={minimum()} max={maximum()}
      onPointerDown={beginDrag} onResize={(value) => { resize(value); save() }} />
    {props.children}
  </div>
}

const likelyModel = (item: AssetBrowserItem | undefined): boolean =>
  !!item?.digest && !!item?.kind?.startsWith('model/') && (item.mediaType?.includes('safetensors') || item.name.toLowerCase().endsWith('.safetensors'))

function selectionItemOf(entry: CollectionEntry | undefined): AssetBrowserItem | undefined {
  const mounted = assetItemOf(entry)
  if (mounted !== undefined) return mounted
  if (entry === undefined || entry.folder !== undefined) return undefined
  const ref = typeof entry.ref === 'object' && entry.ref !== null ? entry.ref as Record<string, unknown> : {}
  const name = typeof ref['name'] === 'string' ? ref['name'] : entry.title
  const digest = typeof ref['digest'] === 'string' ? ref['digest'] : undefined
  const kind = assetEntryKindOf(entry)
  return {
    id: entry.id,
    name,
    ...(kind !== undefined ? { kind } : {}),
    ...(typeof ref['mediaType'] === 'string' ? { mediaType: ref['mediaType'] } : {}),
    ...(typeof ref['size'] === 'number' ? { size: ref['size'] } : {}),
    ...(digest !== undefined ? { digest } : {}),
    source: { id: 'all-assets', label: t('assets.source.all') },
    ...(typeof ref['virtualPath'] === 'string' ? { virtualPath: ref['virtualPath'] } : {}),
    rawRef: entry.ref,
  }
}

const selectionDetailsOf = (entry: CollectionEntry | undefined): NonNullable<CollectionEntry['details']> =>
  (entry?.details ?? []).flatMap((fact) => {
    if (['Name', 'Kind', 'Size', 'Media type', 'Virtual path', 'Digest'].includes(fact.label)) return []
    return [{ ...fact, label: fact.label === 'Source' ? t('assets.fact.providerSource') : fact.label }]
  })

interface AssetDimensions extends OriginalFacts {
  readonly width: number
  readonly height: number
}

function AssetFacts(props: {
  readonly item: AssetBrowserItem
  readonly dimensions?: AssetDimensions | undefined
  readonly metadata: unknown
  readonly metadataState: string
  readonly inspect?: (() => void) | undefined
  readonly additionalFacts?: NonNullable<CollectionEntry['details']> | undefined
  readonly locationFacts?: JSX.Element
}): JSX.Element {
  const message = useAppMessage()
  const mountedFile = () => props.item.source.id.startsWith('mount:') && !props.item.kind?.startsWith('model/')
  return (
    <>
      <dl>
        <Show when={!mountedFile()} fallback={<>
          <MediaFacts mediaType={props.item.mediaType ?? ''} format={mediaFormat(props.item.mediaType) || (props.item.name.includes('.') ? props.item.name.split('.').at(-1)!.toUpperCase() : '')}
            dimensions={props.dimensions} duration={props.dimensions?.duration} fps={props.dimensions?.fps} size={props.item.size} />
        </>}>
        <dt>{message('assets.fact.kind')}</dt><dd><Show when={assetKindOf(props.item)} fallback={message('assets.value.unknown')}>{(kind) => assetKindLabel(kind())}</Show></dd>
        <dt>{message('assets.fact.mediaType')}</dt><dd>{props.item.mediaType ?? message('assets.value.unknown')}</dd>
        <Show when={props.dimensions}>{(dimensions) => <><dt>{message('assets.fact.resolution')}</dt><dd>{formatMediaDimensions(dimensions().width, dimensions().height)}</dd></>}</Show>
        <dt>{message('assets.fact.size')}</dt><dd>{props.item.size === undefined ? message('assets.value.unknown') : formatByteSize(props.item.size)}</dd>
        <dt>{message('assets.fact.source')}</dt><dd>{props.item.source.id === 'all-assets' ? message('assets.source.all') : props.item.source.label}</dd>
        <Show when={props.item.source.id.startsWith('mount:')}><dt>{message('assets.fact.mount')}</dt><dd>{props.item.source.id.slice('mount:'.length)}</dd></Show>
        </Show>
        <Show when={props.item.virtualPath}>{(path) => <><dt>{message('assets.fact.virtualPath')}</dt><dd><ProductPath plain value={path()} /></dd></>}</Show>
        {props.locationFacts}
        <Show when={!props.item.trash && props.item.digest}>{(digest) => <><dt>{message('assets.fact.digest')}</dt><dd><ProductPath plain value={digest()} /></dd></>}</Show>
        <For each={props.additionalFacts}>{(fact) => <><dt>{fact.label}</dt><dd>{fact.text}</dd></>}</For>
      </dl>
      <Show when={likelyModel(props.item) && props.inspect !== undefined}>
        <ProductButton size="compact" type="button" onClick={props.inspect}>{message('assets.metadata.inspect')}</ProductButton>
        <Show when={props.metadataState !== 'idle'}>
          <pre>{props.metadataState === 'ready'
            ? JSON.stringify(props.metadata, null, 2)
            : props.metadataState === 'loading'
              ? message('assets.metadata.loading')
              : props.metadataState === METADATA_INSPECTION_UNSUPPORTED
                ? message('assets.metadata.unsupported')
                : props.metadataState}</pre>
        </Show>
      </Show>
    </>
  )
}

function AssetEntrySelectionContent(props: {
  readonly item: AssetBrowserItem
  readonly preview?: CollectionEntry | undefined
  readonly connection: DinksterConnection
  readonly fileFacts?: FileFacts | undefined
  readonly adapters: readonly AssetSourceAdapter[]
  readonly backendId: string
  readonly backendUrl: string
  readonly additionalFacts: NonNullable<CollectionEntry['details']>
  readonly actions: JSX.Element
  readonly headingActions?: JSX.Element
  readonly locationFacts?: JSX.Element
}) {
  const message = useAppMessage()
  const audioPreferences = createAssetAudioPreferences()
  const actions = useContext(PlayerMenu)
  const [dimensions, setDimensions] = createSignal<AssetDimensions>()
  const [previewFailed, setPreviewFailed] = createSignal(false)
  const media = createMemo(() => {
    const item = props.item
    const kind = item.mediaType?.startsWith('video/') || item.mediaType === 'image/gif' ? 'video' : item.mediaType?.startsWith('audio/') ? 'audio' : undefined
    if (kind === undefined || item.kind !== undefined && !item.kind.startsWith('media/')) return undefined
    const asset = useAsset(props.connection, item.digest ?? '')
    return asset === undefined ? undefined : { kind, digest: item.digest!, asset, mime: item.mediaType! }
  }, undefined, { equals: (before, after) => before?.asset.key === after?.asset.key && before?.kind === after?.kind })
  const [audio, setAudio] = createSignal<string>()
  createEffect(() => {
    const selected = media()
    setAudio(undefined)
    setDimensions(undefined)
    setPreviewFailed(false)
    if (selected?.kind !== 'audio') return
    const request = new AbortController()
    const signal = AbortSignal.any([request.signal, selected.asset.signal])
    let audioUrl: string | undefined
    void (async () => {
        const blob = await selected.asset.blob(signal)
        if (signal.aborted || !selected.asset.current()) return
        if (blob === undefined) { setPreviewFailed(true); return }
        audioUrl = URL.createObjectURL(blob)
        setAudio(audioUrl)
    })().catch(() => { if (!signal.aborted && selected.asset.current()) setPreviewFailed(true) })
    const revoke = () => { setAudio(undefined); if (audioUrl) URL.revokeObjectURL(audioUrl) }
    selected.asset.signal.addEventListener('abort', revoke, { once: true })
    onCleanup(() => { selected.asset.signal.removeEventListener('abort', revoke); request.abort(); revoke() })
  })
  return (
    <>
      <header class="asset-section-heading">
        <h3><FileName value={props.item.name} /></h3>
        <span class="asset-selection-actions">
          <AssetSelectionDetails popup item={props.item} dimensions={dimensions()} adapters={props.adapters} backendId={props.backendId} additionalFacts={props.additionalFacts} locationFacts={props.locationFacts} actions={props.item.trash ? undefined : props.actions} />
          {props.headingActions}
        </span>
      </header>
      <dl class="asset-selection-facts">
        <Show when={dimensions()}>{(value) => <><dt>{message('assets.selection.picture')}</dt><dd data-testid="asset-preview-caption">{formatMediaDimensions(value().width, value().height)}</dd></>}</Show>
        <dt>{message('assets.fact.size')}</dt><dd>{props.item.size === undefined ? message('assets.value.unknown') : formatByteSize(props.item.size)}</dd>
        <Show when={props.item.modifiedAt !== undefined}><dt>{message('assets.selection.made')}</dt><dd><AssetModifiedTime value={props.item.modifiedAt!} /></dd></Show>
        <dt>{message('assets.selection.folder')}</dt><dd class="asset-selection-folder"><Show when={props.item.virtualPath}>{(path) => <ProductPath plain value={path().replace(/^mounts\//, '').split('/').slice(0, -1).join('/')} />}</Show></dd>
      </dl>
      <div class="asset-selection-quiet-facts">
        <Show when={dimensions()}>{(value) => <span>{formatMediaDimensions(value().width, value().height)}, </span>}</Show>
        {props.item.size === undefined ? message('assets.value.unknown') : formatByteSize(props.item.size)}<Show when={props.item.modifiedAt !== undefined}>, <AssetModifiedTime value={props.item.modifiedAt!} /></Show>
      </div>
      <div class="asset-selection-media" tabIndex={actions && props.preview ? 0 : undefined}
        onContextMenu={event => { if (props.preview) actions?.trigger(event) }}
        onKeyDown={event => { if (props.preview && menuKey(event)) actions?.trigger(event) }}>
      <Show when={media()?.kind === 'video' && media()} keyed>{selected =>
        <div class="asset-video-preview" data-testid="asset-selection-video">
          <AssetMotion asset={selected.asset} digest={selected.digest} name={props.item.name} mime={selected.mime} audioPreferences={audioPreferences}
            facts={props.fileFacts && (digest => props.fileFacts!.videoPreview(digest))} onFacts={facts => {
              if (facts.width && facts.height) setDimensions({ ...facts, width: facts.width, height: facts.height })
            }} />
        </div>}
      </Show>
      <Show when={media()?.kind === 'audio'}>
        <Show when={audio()} keyed fallback={<Show when={previewFailed()} fallback={<ProductLoading label={message('preview.loading.audio')} />}>
          <div role="status">{message('preview.unavailable.audio')}</div>
        </Show>}>
          {(src) => <AudioTransport media={{ src, kind: 'audio' }} audioPreferences={audioPreferences} decodeWaveform />}
        </Show>
      </Show>
      <Show when={props.item.mediaType !== 'image/gif' && props.preview}>
        {(entry) => <AssetImage entry={entry()} assetAccess={(digest) => useAsset(props.connection, digest)} place="preview" loading="eager"
          alt={message('assets.preview.alt', { name: props.item.name })}
          fallback={<Show when={previewFailed()}><div class="asset-preview asset-preview-fallback" data-testid="asset-image-fallback" role="status">{message('assets.preview.unavailable')}</div></Show>}
          onError={() => { setPreviewFailed(true); setDimensions(undefined) }}
          onLoad={(event) => {
            const { naturalWidth, naturalHeight } = event.currentTarget
            if (naturalWidth > 0 && naturalHeight > 0) setDimensions({ width: naturalWidth, height: naturalHeight })
          }} />}
      </Show>
      </div>
      <Show when={props.item.trash}>{props.actions}</Show>
    </>
  )
}

function ModelVisibilityAction(props: {
  readonly item: AssetBrowserItem
  readonly connection: ({ readonly api: { readonly models: Pick<DinksterConnection["api"]["models"], "hideModel"> } })
  readonly isCurrent: () => boolean
  readonly onChanged?: (() => void) | undefined
  readonly onHidden: (identity: string, onShown: () => void) => void
}) {
  const message = useAppMessage()
  const [busy, setBusy] = createSignal(false)
  const [hidden, setHidden] = createSignal(false)
  const [error, setError] = createSignal(false)
  let generation = 0
  createEffect(() => {
    props.connection
    props.item
    generation++
    setBusy(false); setHidden(false); setError(false)
  })
  onCleanup(() => { generation++ })
  const hide = async () => {
    if (busy() || !props.isCurrent()) return
    const owner = generation
    const asset = props.item.rawRef
    if (typeof asset !== 'object' || asset === null || !props.item.kind) return
    setBusy(true); setError(false)
    try {
      const state = await props.connection.api.models.hideModel(asset as Record<string, unknown>, props.item.kind)
      if (owner !== generation || !props.isCurrent()) return
      // Hiding appends the selected preference; its identity also covers unhashed local files.
      const identity = state.hiddenModels?.at(-1)?.identities[0] ?? props.item.digest
      if (identity === undefined) throw new Error('Missing hidden model identity')
      setHidden(true)
      props.onHidden(identity, () => { if (owner === generation) setHidden(false) })
      props.onChanged?.()
    } catch {
      if (owner === generation && props.isCurrent()) setError(true)
    } finally { if (owner === generation) setBusy(false) }
  }
  return <section class="model-visibility-action" data-testid="model-visibility-action">
    <Show when={!hidden()}><ProductButton icon={EyeOff} loading={busy()} onClick={() => void hide()}>{message('modelVisibility.hide')}</ProductButton></Show>
    <Show when={error()}><ProductErrorBanner onDismiss={() => setError(false)}>{message('modelVisibility.error')}</ProductErrorBanner></Show>
  </section>
}

/** Bind an Assets-panel selection to the same summary and disclosure used by the picker. */
export function AssetEntrySelection(props: {
  readonly entry: CollectionEntry | undefined
  readonly headingActions?: JSX.Element
  readonly adapters: readonly AssetSourceAdapter[]
  readonly backendId: string
  readonly connection: DinksterConnection
  readonly fileFacts?: FileFacts | undefined
  readonly visibilityConnection?: ({ readonly api: { readonly models: Pick<DinksterConnection["api"]["models"], "hideModel" | "unhideModel"> } })
  readonly onVisibilityChanged?: () => void
  readonly backendUrl: string
  readonly backendLabel?: string | undefined
}) {
  const message = useAppMessage()
  const principal = createMemo(() => useSignal(props.connection.principalGeneration))
  const selection = createMemo<{ item: AssetBrowserItem; identity: string; connection: typeof props.connection; backendUrl: string; project: string; principal: number } | undefined>((previous) => {
    const item = selectionItemOf(props.entry)
    if (item === undefined) return undefined
    // Equivalent page refreshes keep the preview; a different scope retires it.
    const scope = { identity: item.digest ?? item.id, connection: props.connection, backendUrl: props.backendUrl, project: activeProjectId(), principal: principal()() }
    if (previous?.identity === scope.identity && previous.connection === scope.connection && previous.backendUrl === scope.backendUrl && previous.project === scope.project && previous.principal === scope.principal) {
      return previous
    }
    return { get item() { return selectionItemOf(props.entry) ?? item }, ...scope }
  })
  const [notification, setNotification] = createSignal<ProductToastNotification>()
  const [showError, setShowError] = createSignal(false)
  let showing = false
  createEffect(() => { props.connection; props.backendUrl; activeProjectId(); setNotification(undefined); setShowError(false) })
  return (
    <section class="asset-selection-summary asset-browser-selection" data-testid="asset-selection-summary" aria-label={message('assets.selection.title')}>
      <Show when={showError()}><ProductErrorBanner onDismiss={() => setShowError(false)}>{message('modelVisibility.error')}</ProductErrorBanner></Show>
      <Show when={selection()} keyed fallback={
        <>
          <header class="asset-section-heading">
            <div>
              <span class="asset-section-eyebrow">{message('assets.selection.title')}</span>
              <h3>{message('assets.selection.empty.title')}</h3>
            </div>
          </header>
          <ProductEmptyState testId="asset-selection-empty" title={message('assets.selection.empty.detail')} />
        </>
      }>
        {(selection) => {
          const selected = () => selection.item
          const localBinding = () => {
            const ref = selected().rawRef
            return typeof ref === 'object' && ref !== null && 'localBinding' in ref
          }
          const connection = props.connection
          const backendUrl = props.backendUrl
          const project = activeProjectId()
          return <>
            <Show when={props.visibilityConnection && selected().kind?.startsWith('model/') && selected().virtualPath && (selected().digest || localBinding()) ? props.visibilityConnection : undefined}>{(visibility) => <ModelVisibilityAction
              item={selected()} connection={visibility()} onChanged={props.onVisibilityChanged}
              onHidden={(identity, onShown) => {
                const visibilityConnection = visibility()
                const current = () => props.connection === connection && props.backendUrl === backendUrl && activeProjectId() === project
                const show = async () => {
                  if (!current() || showing) return
                  showing = true
                  setShowError(false)
                  try {
                    await visibilityConnection.api.models.unhideModel(identity)
                    if (current()) { onShown(); props.onVisibilityChanged?.() }
                  } catch {
                    if (current()) setShowError(true)
                  } finally { showing = false }
                }
                setNotification({ message: message('modelVisibility.hidden', { name: selected().name }),
                  action: { label: message('modelVisibility.undo'), icon: Undo2, onSelect: () => { void show() } },
                })
              }}
              isCurrent={() => props.connection === connection && props.backendUrl === backendUrl && activeProjectId() === project} />}</Show>
            <Show when={!selected().trash && selected().digest} fallback={<AssetEntrySelectionContent item={selected()} connection={props.connection} fileFacts={props.fileFacts} preview={isBrowserPreviewable({ ...selected(), availability: 'available' }) ? props.entry : undefined} adapters={props.adapters} backendId={props.backendId} backendUrl={props.backendUrl} additionalFacts={selectionDetailsOf(props.entry)} headingActions={props.headingActions} actions={<Show when={selected().trash}>{copy => <div class="asset-selection-quiet-facts"><ProductPath plain value={selected().virtualPath!} />{copy().expiry}</div>}</Show>} />}>
              {(ref) => <AssetFileLocation compact
              connection={connection} backendUrl={backendUrl} backendLabel={props.backendLabel}
              digest={ref()} name={selected().name} project={project}
              isCurrent={() => props.connection === connection && props.backendUrl === backendUrl && activeProjectId() === project}>
                {(paths, actions) => <AssetEntrySelectionContent item={selected()} connection={props.connection} fileFacts={props.fileFacts} preview={isBrowserPreviewable({ ...selected(), availability: 'available' }) ? props.entry : undefined} adapters={props.adapters} backendId={props.backendId} backendUrl={props.backendUrl} additionalFacts={selectionDetailsOf(props.entry)} actions={actions} headingActions={props.headingActions} locationFacts={paths} />}
              </AssetFileLocation>}
            </Show>
          </>
        }}
      </Show>
      <ProductToast notification={notification()} onDismiss={() => setNotification(undefined)} />
    </section>
  )
}

/**
 * The picker selection panel's closed "Details" disclosure for one picked
 * asset. Callers key this on the item (identity change remounts) so the
 * inspection lifecycle can never mix assets.
 */
export function AssetSelectionDetails(props: {
  readonly popup?: boolean
  readonly actions?: JSX.Element
  readonly item: AssetBrowserItem
  readonly dimensions?: AssetDimensions | undefined
  readonly adapters: readonly AssetSourceAdapter[]
  readonly backendId: string
  readonly additionalFacts?: NonNullable<CollectionEntry['details']> | undefined
  readonly locationFacts?: JSX.Element
}) {
  const message = useAppMessage()
  const [metadata, setMetadata] = createSignal<unknown>()
  const [metadataState, setMetadataState] = createSignal('idle')
  let alive = true
  onCleanup(() => {
    alive = false
  })
  const inspect = (): void => {
    const adapter = props.adapters.find((a) => a.id === props.item.source.id)
    if (!adapter || metadataState() === 'loading') return
    setMetadataState('loading')
    void inspectAssetMetadata({
      backendId: props.backendId,
      source: adapter,
      item: props.item,
      stillCurrent: () => alive,
      apply: (state, value) => {
        setMetadata(value)
        setMetadataState(state)
      },
    })
  }
  const canInspect = (): boolean => props.adapters.some((adapter) => adapter.id === props.item.source.id)
  const facts = () => <AssetFacts item={props.item} dimensions={props.dimensions} metadata={metadata()} metadataState={metadataState()} inspect={canInspect() ? inspect : undefined} additionalFacts={props.additionalFacts} locationFacts={props.locationFacts} />
  if (props.popup) return <MediaInfo name={props.item.name} mediaType={props.item.mediaType ?? ''}
    dimensions={props.dimensions} size={props.item.size} duration={props.dimensions?.duration} fps={props.dimensions?.fps}
    path={props.item.virtualPath} digest={props.item.trash ? undefined : props.item.digest}>
    <dl>
      {props.locationFacts}
      <dt>{message('assets.fact.source')}</dt><dd>{props.item.source.label}</dd>
      <Show when={props.item.modifiedAt !== undefined}><dt>{message('assets.selection.made')}</dt><dd><AssetModifiedTime value={props.item.modifiedAt!} /></dd></Show>
      <For each={props.additionalFacts}>{fact => <><dt>{fact.label}</dt><dd>{fact.text}</dd></>}</For>
    </dl>
    <Show when={likelyModel(props.item)}>{facts()}</Show>
    {props.actions}
  </MediaInfo>
  return <div class="asset-rail-details" data-testid="asset-rail-details">
    <ProductDisclosure title={message('assets.details.title')}>{facts()}</ProductDisclosure>
  </div>
}
