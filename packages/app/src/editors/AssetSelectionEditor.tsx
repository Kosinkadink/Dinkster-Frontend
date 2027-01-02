import { createEffect, createMemo, createSignal, onCleanup, Show } from 'solid-js'
import { localCollectionSource, type Json } from '@dinkster/core'
import { Check, File, RotateCw, X } from 'lucide-solid'
import type { AssetSelectionOption, DinksterConnection } from '@dinkster/client'
import { CollectionPanel } from '../CollectionPanel.js'
import { ProductButton } from '../ProductControls.js'
import { ProductActionFooter } from '../ProductForm.js'
import { createPageLoad, type PageLoadError, ProductPanelMessage, ProductButton as SharedButton } from '@dinkster/ui'
import { dataRead } from '../data-invalidation.js'
import { pageLoadFailure } from '../request-failure.js'
import { useAppMessage } from '../locale.js'
import { ProductRetryButton } from '@dinkster/ui'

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
  const page = createPageLoad<{ options: readonly AssetSelectionOption[]; authority: unknown }>()
  const options = () => page.value()?.options
  const error = () => page.error() as PageLoadError | undefined
  const [selected, setSelected] = createSignal(typeof props.initial === 'string' ? props.initial : undefined)
  const [scopeGeneration, setScopeGeneration] = createSignal(0)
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
    if (scope?.connection !== connection || scope.kind !== kind || scope.project !== project || scope.authority !== authority) {
      setScopeGeneration((generation) => generation + 1)
    }
    scope = { connection, kind, project, authority }
    await page.load(dataRead(connection, 'asset-selections', [kind, project, authority], async () => {
      try {
        const options = await connection.listAssetSelections(kind, abort.signal, project)
        abort.signal.throwIfAborted()
        if (authority !== props.authority?.()) throw new DOMException('Source authority changed', 'AbortError')
        return { options, authority }
      } catch (reason) {
        abort.signal.throwIfAborted()
        if (authority !== props.authority?.()) throw reason
        throw pageLoadFailure(reason, message('panel.assetsLoadFailed'))
      }
    }))
  }
  createEffect(() => { void refresh() })
  const sources = createMemo(() => {
    const entries = (options() ?? []).map((option) => ({
      id: option.name, title: option.name,
      badges: [message(option.shape === 'literal' ? 'assetSelection.noFile' : option.shape === 'pair' ? 'assetSelection.filePair' : option.shape === 'directory' ? 'assetSelection.directory' : 'assetSelection.file')],
    }))
    return [{ ...localCollectionSource({
      id: 'source-selections', label: message('assetSelection.sourceOptions'),
      corpus: () => entries,
    }), readIdentity: () => ({ owner: props.connection, key: JSON.stringify(['source-selection-rows', props.kind, props.project, props.authority?.()]) }) }]
  })
  const displayed = () => options()?.find((option) => option.name === selected())
  const current = () => !page.pending() && !error() && page.value()?.authority === props.authority?.()
    ? displayed() : undefined
  return <div class="widget-editor asset-editor widget-modal-editor" data-testid="asset-selection-editor">
    <div class="asset-editor-context"><strong>{message('assetSelection.sourceSelection')}</strong><span>{props.kind}</span></div>
    <Show when={error()} keyed>{(failure) => <ProductPanelMessage tone="error" message={failure.message}
      action={failure.retryable ? <ProductRetryButton pending={page.pending()} onClick={refresh} /> : undefined} />}</Show>
    <Show when={!error()}>
    <div class="asset-editor-body">
      <section class="asset-browser-section" aria-label={message('assetSelection.sourceOptions')} inert={page.pending()} aria-busy={page.pending()}>
        <Show when={scopeGeneration()} keyed>{(_scope) =>
          <CollectionPanel sources={sources()} variant="select" defaultMode="list" searchPriority="primary"
            searchLabel={message('assetSelection.searchOptions')} searchPlaceholder={message('assetSelection.searchOptions')}
            renderState={() => options() === undefined ? <p class="asset-source-description">{message('assets.sourceReading')}</p> : undefined}
            pick={{ pickable: () => true, onPick: (entry) => setSelected(entry.id), selected: (entry) => entry.id === selected() }}
            initialSelection={(entry) => entry.id === selected()}
          />
        }</Show>
      </section>
      <section class="asset-selection-summary" aria-label={message('assetSelection.selection')}>
        <header class="asset-section-heading"><div><span class="asset-section-eyebrow">{message('assetSelection.selection')}</span>
          <h3>{selected() ?? message('assets.selection.empty.title')}</h3></div></header>
        <Show when={displayed()} fallback={<p class="asset-source-description">{options() === undefined
          ? message('assets.sourceReading') : selected() === undefined
            ? message('assetSelection.chooseSource') : message('assetSelection.optionUnavailable')}</p>}>
          {(option) => <p class="asset-source-description">{message(option().shape === 'literal' ? 'assetSelection.literalDescription'
            : option().shape === 'pair' ? 'assetSelection.pairDescription'
              : option().shape === 'directory' ? 'assetSelection.directoryDescription'
                : 'assetSelection.fileDescription')}</p>}
        </Show>
      </section>
    </div>
    </Show>
    <ProductActionFooter>
      <Show when={!error()}><ProductButton icon={RotateCw} onClick={() => { void refresh() }}>{message('assetSelection.refresh')}</ProductButton></Show>
      <Show when={!error() && props.browseFiles}><ProductButton icon={File} onClick={() => props.browseFiles?.()}>{message('assetSelection.browse')}</ProductButton></Show>
      <ProductButton icon={X} onClick={props.close}>{message('common.cancel')}</ProductButton>
      <Show when={!error()}>
      <ProductButton icon={Check} variant="primary" disabled={current() === undefined} onClick={() => {
        const option = current()
        if (!page.pending() && option !== undefined) props.commit(option.name)
      }}>{message('assetSelection.use')}</ProductButton>
      </Show>
    </ProductActionFooter>
  </div>
}
