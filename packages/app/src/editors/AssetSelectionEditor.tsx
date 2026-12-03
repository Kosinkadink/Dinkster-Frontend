import { createEffect, createMemo, createSignal, onCleanup, Show } from 'solid-js'
import { localCollectionSource, type Json } from '@dinkster/core'
import { Check, File, RotateCw, X } from 'lucide-solid'
import type { AssetSelectionOption, DinksterConnection } from '@dinkster/client'
import { CollectionPanel } from '../CollectionPanel.js'
import { ProductButton } from '../ProductControls.js'
import { ProductActionFooter } from '../ProductForm.js'
import { PageLoadError, ProductPanelMessage, ProductButton as SharedButton } from '@dinkster/ui'
import { SearchState } from '../SearchSurface.js'
import { pageLoadFailure } from '../request-failure.js'
import { useAppMessage } from '../locale.js'
import RotateCcw from 'lucide-solid/icons/rotate-ccw'

export function AssetSelectionEditor(props: {
  readonly connection: Pick<DinksterConnection, 'listAssetSelections'>
  readonly kind: string
  readonly initial: Json | undefined
  readonly commit: (value: Json) => void
  readonly close: () => void
  readonly browseFiles?: (() => void) | undefined
  readonly authority?: (() => unknown) | undefined
  readonly project?: string | undefined
}) {
  const message = useAppMessage()
  const [options, setOptions] = createSignal<readonly AssetSelectionOption[]>()
  const [error, setError] = createSignal<PageLoadError>()
  const [reading, setReading] = createSignal(true)
  const [selected, setSelected] = createSignal(typeof props.initial === 'string' ? props.initial : undefined)
  const [loadedAuthority, setLoadedAuthority] = createSignal<unknown>()
  let scope: { connection: typeof props.connection; kind: string; project: string | undefined; authority: unknown } | undefined
  let request: AbortController | undefined
  onCleanup(() => request?.abort())
  const refresh = async (): Promise<void> => {
    request?.abort()
    const abort = new AbortController()
    request = abort
    const connection = props.connection
    const authority = props.authority?.()
    const kind = props.kind
    const project = props.project
    if (scope?.connection !== connection || scope.kind !== kind || scope.project !== project || scope.authority !== authority)
      setOptions(undefined)
    scope = { connection, kind, project, authority }
    setReading(true)
    setError(undefined)
    try {
      const current = await connection.listAssetSelections(kind, abort.signal, project)
      if (!abort.signal.aborted && connection === props.connection && authority === props.authority?.()) {
        setLoadedAuthority(() => authority)
        setOptions(current)
      }
    } catch (reason) {
      if (!abort.signal.aborted) setError(pageLoadFailure(reason, message('panel.assetsLoadFailed')))
    } finally {
      if (!abort.signal.aborted) setReading(false)
    }
  }
  createEffect(() => { void refresh() })
  const sources = createMemo(() => [localCollectionSource({
    id: 'source-selections', label: 'Source options',
    corpus: () => (options() ?? []).map((option) => ({
      id: option.name, title: option.name,
      badges: [option.shape === 'literal' ? 'No file' : option.shape === 'pair' ? 'File pair' : option.shape === 'directory' ? 'Directory' : 'File'],
    })),
  })])
  const displayed = () => options()?.find((option) => option.name === selected())
  const current = () => !reading() && !error() && loadedAuthority() === props.authority?.()
    ? displayed() : undefined
  return <div class="widget-editor asset-editor widget-modal-editor" data-testid="asset-selection-editor">
    <div class="asset-editor-context"><strong>Source selection</strong><span>{props.kind}</span></div>
    <Show when={error()} keyed>{(failure) => <ProductPanelMessage tone="error" message={failure.message}
      action={failure.retryable ? <SharedButton density="panel" icon={RotateCcw} onClick={() => void refresh()}>{message('common.tryAgain')}</SharedButton> : undefined} />}</Show>
    <Show when={!error()}>
    <div class="asset-editor-body">
      <section class="asset-browser-section" aria-label="Source options" inert={reading()} aria-busy={reading()}>
        <Show when={options() !== undefined} fallback={
          <Show when={error() === undefined}><SearchState kind="loading" title="Loading source options" detail="Reading current granted roots." /></Show>
        }>
          <CollectionPanel sources={sources()} variant="select" defaultMode="list" searchPriority="primary"
            searchLabel="Search source options" searchPlaceholder="Search source options"
            pick={{ pickable: () => true, onPick: (entry) => setSelected(entry.id), selected: (entry) => entry.id === selected() }}
            initialSelection={(entry) => entry.id === selected()}
          />
        </Show>
      </section>
      <section class="asset-selection-summary" aria-label="Selection">
        <header class="asset-section-heading"><div><span class="asset-section-eyebrow">Selection</span>
          <h3>{selected() ?? 'Nothing selected'}</h3></div></header>
        <Show when={displayed()} fallback={<p class="asset-source-description">{options() === undefined
          ? 'Reading' : selected() === undefined
            ? 'Choose a source option from the list.' : 'This option is not currently available under the granted roots.'}</p>}>
          {(option) => <p class="asset-source-description">{option().shape === 'literal' ? 'This option opens no file.'
            : option().shape === 'pair' ? 'Both files are resolved together inside one granted root.'
              : option().shape === 'directory' ? 'Read-only directory selection inside a granted root.'
                : 'File selected by its original source name.'}</p>}
        </Show>
      </section>
    </div>
    </Show>
    <ProductActionFooter>
      <Show when={!error()}><ProductButton icon={RotateCw} onClick={() => { void refresh() }}>Refresh</ProductButton></Show>
      <Show when={!error() && props.browseFiles}><ProductButton icon={File} onClick={() => props.browseFiles?.()}>Browse files</ProductButton></Show>
      <ProductButton icon={X} onClick={props.close}>Cancel</ProductButton>
      <Show when={!error()}>
      <span class="asset-source-commit" classList={{ 'asset-source-commit-pending': reading() || options() === undefined }}
        aria-hidden={reading() || options() === undefined} inert={reading() || options() === undefined}>
      <ProductButton icon={Check} variant="primary" disabled={current() === undefined} onClick={() => {
        const option = current()
        if (option !== undefined) props.commit(option.name)
      }}>Use selection</ProductButton>
      </span>
      </Show>
    </ProductActionFooter>
  </div>
}
