import { createEffect, createMemo, createSignal, onCleanup, Show, type Component } from 'solid-js'
import { activeLocale, assetMultiSelect, type CollectionEntry, type ReadonlySignal, type WidgetSpec, type TypeExpr } from '@dinkster/core'
import { CanvasRowField, CanvasRowPopup, ProductButton, ProductInlineProblem, type CanvasBox, ProductScrollbar } from '@dinkster/ui'
import Check from 'lucide-solid/icons/check'
import Folder from 'lucide-solid/icons/folder'
import Mic from 'lucide-solid/icons/mic'
import Upload from 'lucide-solid/icons/upload'
import { CollectionPanel } from '../CollectionPanel.js'
import type { CollectionViewMode } from '../collections.js'
import { ProductNotice } from '../ProductForm.js'
import { ProductFileInput } from '../ProductControls.js'
import { FileName } from '../FileName.js'
import { Icon } from '../Icon.js'
import { assetCollectionSource, assetEntryPickable, assetItemOf } from '../asset-browser/collection-adapter.js'
import { AssetCard, AssetRow, assetFacts, createAssetPreview } from '../asset-browser/asset-tiles.js'
import { AssetPlaceMenu, AssetViewSwitch, assetPlaceLabel, assetSort } from '../asset-browser/control-bar.js'
import { committableAssetRef, mediaKindForAccept, pickerScope } from '../asset-browser/helpers.js'
import { mountAssetSource } from '../asset-browser/mountAssetSource.js'
import { createAssetSourceDiscovery } from '../asset-browser/asset-source-discovery.js'
import { AssetModifiedTime } from '../asset-browser/presentation.js'
import { activeProjectId } from '../projects.js'
import { useAppMessage, useModelKindLabel } from '../locale.js'
import type { Backend } from '../app-state.js'
import type { WidgetEditorImplementationProps, WidgetEditorState } from '../WidgetEditorController.js'
import { placeRow, type RowPlacement } from './row-placement.js'
import { AssetQuickModels } from './AssetQuickModels.js'
import { failureMessage } from '../request-failure.js'

/** A source-selection field that can also hold a file, such as a VAE that may instead come from the checkpoint. */
export function assetSelectionHoldsFile(kind: string | undefined, type: TypeExpr | undefined): boolean {
  return kind === 'model/vae' && type?.kind === 'union' && type.names.includes('ASSET')
}

export function assetQuickListAllowed(spec: WidgetSpec | undefined, type: TypeExpr | undefined, mergeableTypes?: readonly string[]): boolean {
  return spec !== undefined && spec.place !== true &&
    (spec.selection !== true || assetSelectionHoldsFile(spec.kind, type)) &&
    !(type !== undefined && assetMultiSelect(type, mergeableTypes))
}

export interface AssetQuickListProps extends Pick<WidgetEditorImplementationProps,
  'close' | 'commitValue' | 'commitPending' | 'commitError'> {
  readonly state: Pick<WidgetEditorState, 'spec' | 'initial' | 'label'>
  readonly backend: Backend
  readonly current: () => boolean
  readonly placement: () => RowPlacement
  readonly bounds: () => CanvasBox
  readonly look: 'original' | 'flat-title'
  readonly labelAbove?: boolean
  readonly focusRow?: () => void
  readonly moveRow?: (direction: 1 | -1) => void
  readonly handOff?: () => void
  readonly bindClickAway?: (handler: (() => unknown) | undefined) => void
  /** Opens the chooser; `record` opens it recording a sound. */
  readonly browse: (record?: boolean) => void
  readonly add: (file: File) => void
}

/** The name of the picture under the pointer, with its facts and age at the right. */
function GridCaption(props: { readonly entry: CollectionEntry; readonly assetUrl: (digest: string) => string; readonly principal: ReadonlySignal<number> }) {
  const message = useAppMessage()
  const typeLabel = useModelKindLabel('singular')
  const [element, setElement] = createSignal<Element>()
  const preview = createAssetPreview(() => props.entry, props.assetUrl, element, () => props.principal)
  const modified = () => assetItemOf(props.entry)?.modifiedAt
  return <div ref={setElement} class="asset-quick-caption" data-testid="asset-quick-caption">
    <FileName value={props.entry.title} />
    <span class="asset-quick-caption-facts">
      {assetFacts(props.entry, preview(), 'row', message('assets.kind.model'), typeLabel, (count) => message('assets.fact.lines', { count }))}
    </span>
    <Show when={modified() !== undefined}><AssetModifiedTime value={modified()!} /></Show>
  </div>
}

/**
 * The list that opens from a file field on a node: every file that fits the
 * field from all places, in the Assets panel's order, narrowed by a place and
 * by the typed name. A model field lists its models instead.
 */
export const AssetQuickList: Component<AssetQuickListProps> = (props) => {
  const message = useAppMessage()
  const ed = props.state
  const backend = props.backend
  const project = activeProjectId()
  let live = true
  let connectionChanged = false
  const unsubscribe = backend.connection.status.subscribe(() => { connectionChanged = true })
  onCleanup(() => { live = false; unsubscribe() })
  const current = () => live && !connectionChanged && props.current() && activeProjectId() === project
  const acceptValue = ed.spec?.options['accept']
  const accept = Array.isArray(acceptValue) ? acceptValue.filter((item): item is string => typeof item === 'string') : []
  const kind = ed.spec?.kind ?? mediaKindForAccept(accept)
  const modelKind = kind?.startsWith('model/') === true ? kind : undefined
  const assetUrl = (digest: string) => backend.connection.assetUrl(digest)
  const matchesStoredAsset = (entry: CollectionEntry): boolean => {
    const ref = assetItemOf(entry)
    const initial = ed.initial
    return typeof initial === 'object' && initial !== null && 'digest' in initial && 'virtualPath' in initial &&
      initial.digest === ref?.digest && initial.virtualPath === ref?.virtualPath
  }
  const scope = pickerScope(kind, accept)
  const discovery = createAssetSourceDiscovery(() => backend.connection, () => scope.kind, () => modelKind === undefined)
  const adapters = discovery.sources
  const discoveryError = () => {
    const failure = discovery.page.error()
    return failure === undefined ? undefined : failureMessage(failure, message('assets.picker.loadFailed'))
  }
  const [error, setError] = createSignal<string>()
  const [query, setQuery] = createSignal('')
  const [input, setInput] = createSignal<HTMLInputElement>()
  const [mode, setMode] = createSignal<CollectionViewMode>('list')
  const [pointed, setPointed] = createSignal<CollectionEntry>()
  const [held, setHeld] = createSignal<CollectionEntry>()
  let frame!: HTMLDivElement
  let chooser!: HTMLInputElement
  let lastButton: HTMLButtonElement | undefined
  // The held file may lie beyond the loaded pages, so the Grid caption looks it up by name.
  const stored = ed.initial
  const storedName = typeof stored === 'object' && stored !== null && 'virtualPath' in stored && typeof stored.virtualPath === 'string'
    ? stored.virtualPath.slice(stored.virtualPath.lastIndexOf('/') + 1) : ''
  let heldLookup = false
  const sources = createMemo(() => {
    const mounts = adapters()
    if (mounts === undefined || mounts.length === 0) return []
    const ids = mounts.map((mount) => mount.id.slice('mount:'.length))
    return [mountAssetSource(backend.connection, ids), ...mounts].map((adapter) => ({
      ...assetCollectionSource(adapter, { assetUrl, ...(scope.kind && { fixedKind: scope.kind }), ...(scope.accept && { accept: scope.accept }) }),
      label: adapter.id === 'all-mounts' ? message('assets.place.all') : assetPlaceLabel(adapter.label, message),
      folders: false,
    }))
  })
  createEffect(() => {
    const all = sources()[0]
    if (all === undefined || storedName === '' || heldLookup) return
    heldLookup = true
    void all.page({ query: storedName, limit: 24, recursive: true }).then((page) => {
      const entry = page.items.find(matchesStoredAsset)
      if (current() && held() === undefined && entry !== undefined) setHeld(entry)
    }).catch(() => undefined)
  })
  createEffect(() => placeRow(frame, props.placement()))
  props.bindClickAway?.(() => { if (props.commitPending()) return false; props.close(); return true })
  onCleanup(() => props.bindClickAway?.(undefined))
  const handOff = (file?: File, record?: boolean): void => {
    if (!current() || props.commitPending()) return
    props.handOff?.()
    if (file === undefined) props.browse(record)
    else props.add(file)
  }
  const commit = (ref: Parameters<typeof props.commitValue>[0] | undefined): void => {
    if (!current()) { setError(message('assets.quickList.changed')); return }
    if (ref !== undefined) void props.commitValue(ref)
  }
  const lastAction = (element: HTMLButtonElement) => { lastButton = element }
  return <div ref={frame} class="widget-in-row-field" data-testid="widget-editor" data-editor-mode="ASSET" data-editor-surface="asset-quick-list"
    onKeyDown={(event) => {
      if (event.isComposing || event.defaultPrevented) return
      if (event.key === 'Escape') { event.preventDefault(); props.close(); props.focusRow?.() }
      if (event.key === 'Tab' && !props.commitPending() &&
        (event.shiftKey ? event.target === input() : event.target === lastButton)) {
        event.preventDefault(); props.close(); props.moveRow?.(event.shiftKey ? -1 : 1)
      }
    }}>
    <CanvasRowField look={props.look} rowWidth={props.placement().rowWidth} rowScale={props.placement().rowScale} place={props.placement().place} zoomed={props.placement().rowScale > 1}
      label={props.labelAbove ? '' : ed.label} value={query()} onInput={setQuery} inputLabel={ed.label} placeholder={message('assets.quickList.placeholder')}
      inputRef={(element) => { setInput(element); queueMicrotask(() => element.focus()) }} />
    <CanvasRowPopup row={props.placement().screen} bounds={props.bounds()} scale={props.placement().rowScale} width={props.placement().panelWidth}>
      <div class="asset-quick-list" data-view={modelKind !== undefined ? 'models' : mode()}>
        <Show when={error()}>{(value) => <ProductNotice tone="error">{value()}</ProductNotice>}</Show>
        <div class="asset-quick-body">
        <Show when={modelKind === undefined} fallback={<AssetQuickModels connection={backend.connection} kind={modelKind!} query={query}
          initial={ed.initial} onPick={commit} />}>
          <Show when={adapters() !== undefined} fallback={
            <Show when={discoveryError()} fallback={
              <Show when={discovery.page.pending()}><p class="asset-quick-status" role="status">{message('assets.quickList.loading')}</p></Show>
            }>{(failure) =>
              <div class="asset-quick-status">
                <ProductInlineProblem message={failure()} onRetry={() => discovery.load()} retryPending={discovery.page.pending()} />
              </div>
            }</Show>
          }>
            <Show when={sources().length > 0} fallback={
              <Show when={discovery.probing() && discovery.probeFailures().length === 0} fallback={
                <Show when={discovery.probeFailures().length > 0} fallback={<p class="asset-quick-status">{message('assets.quickList.empty')}</p>}>
                  <div class="asset-quick-status">
                    <ProductInlineProblem
                      message={message('assets.place.probeFailed', { places: new Intl.ListFormat(activeLocale.get().tag, { type: 'conjunction' }).format(discovery.probeFailures().map((f) => assetPlaceLabel(f.mountId, message))) })}
                      onRetry={() => discovery.retryProbes()} retryPending={discovery.probing()} />
                  </div>
                </Show>
              }>
                <p class="asset-quick-status" role="status">{message('assets.quickList.loading')}</p>
              </Show>
            }>
              <CollectionPanel sources={sources()} initialSourceId="all-mounts"
                search={{ query, input }} recursive sort={assetSort()} pageSize={24} pagination="scroll" hideCount
                errorMessage={message('assets.picker.loadFailed')}
                modeKey={`dinkster.asset-quick-view:${kind ?? 'file'}`} defaultMode={kind === 'media/image' ? 'grid' : 'list'}
                navigation={(controls) => {
                  createEffect(() => setMode(controls.mode()))
                  return <div class="asset-control-row asset-quick-top">
                    <AssetPlaceMenu placeIcon={false} places={sources().map((source) => ({ id: source.id, label: source.label }))} allId="all-mounts"
                      selectedId={controls.selectedId()} folder="" onFolder={() => {}} onSelect={(id) => controls.select(id)} />
                    <AssetViewSwitch iconOnly mode={controls.mode()} onMode={controls.setMode} />
                  </div>
                }}
                entryContent={(entry, _selected, scope) => {
                  createEffect(() => { if (matchesStoredAsset(entry())) setHeld(entry()) })
                  return <Show when={scope.mode() === 'grid'} fallback={<AssetRow entry={entry()} assetUrl={assetUrl} principal={backend.connection.principalGeneration}>
                    <Show when={matchesStoredAsset(entry())}><span class="asset-quick-check"><Icon icon={Check} /></span></Show>
                  </AssetRow>}>
                    <span class="asset-quick-picture" onPointerEnter={() => setPointed(entry())}
                      onPointerLeave={() => { if (pointed() === entry()) setPointed(undefined) }}>
                      <AssetCard entry={entry()} assetUrl={assetUrl} principal={backend.connection.principalGeneration} pictureOnly picked={matchesStoredAsset(entry()) ? true : undefined}>
                        <span class="dinkster-visually-hidden">{entry().title}</span>
                      </AssetCard>
                    </span>
                  </Show>
                }}
                initialSelection={matchesStoredAsset}
                pick={{ pickable: assetEntryPickable(accept, kind), selected: matchesStoredAsset,
                  onPick: (entry) => { const item = assetItemOf(entry); commit(item === undefined ? undefined : committableAssetRef(item)) } }} />
              <Show when={mode() === 'grid'}>
                <Show when={pointed() ?? held()} keyed fallback={<div class="asset-quick-caption" />}>
                  {(entry) => <GridCaption entry={entry} assetUrl={assetUrl} principal={backend.connection.principalGeneration} />}
                </Show>
              </Show>
              <Show when={discovery.probeFailures().length > 0}>
                <div class="asset-quick-status">
                  <ProductInlineProblem
                    message={message('assets.place.probeFailed', { places: new Intl.ListFormat(activeLocale.get().tag, { type: 'conjunction' }).format(discovery.probeFailures().map((f) => assetPlaceLabel(f.mountId, message))) })}
                    onRetry={() => discovery.retryProbes()} retryPending={discovery.probing()} />
                </div>
              </Show>
            </Show>
          </Show>
        </Show>
        </div>
        <Show when={props.commitError()}>{(value) => <ProductNotice tone="error">{value()}</ProductNotice>}</Show>
        <div class="asset-quick-actions">
          <ProductButton icon={Folder} ref={lastAction} onClick={() => handOff()}>{message('assets.quickList.browse')}</ProductButton>
          <Show when={modelKind === undefined}>
            <ProductButton icon={Upload} ref={lastAction} onClick={() => chooser.click()}>{message('assets.quickList.uploadAction')}</ProductButton>
          </Show>
          <Show when={kind === 'media/audio'}>
            <ProductButton icon={Mic} ref={lastAction} onClick={() => handOff(undefined, true)}>{message('assets.quickList.record')}</ProductButton>
          </Show>
        </div>
      </div>
      <ProductScrollbar />
    </CanvasRowPopup>
    <ProductFileInput ref={chooser} accept={accept.join(',')} onChange={(event) => {
      const file = event.currentTarget.files?.[0]
      event.currentTarget.value = ''
      if (file !== undefined) handOff(file)
    }} />
  </div>
}
