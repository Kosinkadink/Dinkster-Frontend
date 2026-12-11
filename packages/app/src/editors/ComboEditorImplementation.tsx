import type { Json, WidgetSpec } from '@dinkster/core'
import { isComboValue } from '@dinkster/core'
import { defaultTokens, presentedType } from '@dinkster/canvas'
import { createPageLoad, invalidatePageReads, retainedPageRead, ProductSearchTypeLabel, ProductScrollbar } from '@dinkster/ui'
import Check from 'lucide-solid/icons/check'
import { CircleX, Pencil, RotateCw } from 'lucide-solid'
import ChevronLeft from 'lucide-solid/icons/chevron-left'
import ChevronRight from 'lucide-solid/icons/chevron-right'
import Folder from 'lucide-solid/icons/folder'
import X from 'lucide-solid/icons/x'
import { batch, createEffect, createMemo, createSignal, For, onCleanup, Show, type Component, type JSX } from 'solid-js'
import { createStore, reconcile } from 'solid-js/store'
import { comboOptions, remoteComboRefreshCanAdvance } from '../app-view-rows.js'
import { clampComboHighlight, comboMenuEntries, comboRenderWindow, scrollComboHighlightIntoView, type ComboHighlightSource, type ComboOption, type ComboRenderWindow } from '../combo-search.js'
import { Icon } from '../Icon.js'
import { useAppMessage } from '../locale.js'
import { failureMessage } from '../request-failure.js'
import { ProductActionFooter, ProductNotice } from '../ProductForm.js'
import { ProductButton, ProductTextInput } from '../ProductControls.js'
import { withMaterializeFrames, type WidgetEditorImplementationProps, type WidgetEditorProps, type WidgetEditorState } from '../WidgetEditorController.js'
import { ComboOptionsEditor } from './ComboOptionsEditor.js'

interface RemoteSource {
  readonly client: ReturnType<WidgetEditorImplementationProps['editor']['app']['backendForTab']>['scopedClient']
  readonly route: string
  readonly authority: number
}
type RemoteState =
  | { readonly state: 'loading'; readonly source: RemoteSource }
  | { readonly state: 'ready' | 'stale'; readonly source: RemoteSource; readonly options: readonly ComboOption[]; readonly refreshing: boolean; readonly message?: string }
  | { readonly state: 'unavailable'; readonly source: RemoteSource; readonly message: string }

export function createRemoteCombo(props: WidgetEditorImplementationProps, multi = false, draftGeneration = () => 0) {
  const ed = props.editor.ed
  const spec = ed.spec!
  return createComboChoices({
    spec, initial: ed.initial, tick: props.editor.app.backendsTick,
    client: () => props.editor.app.backendForTab(ed.tab).scopedClient,
    commitPending: props.commitPending,
    prepareLoad: (refresh, previous) => {
      const sourceSpec = spec.remote!
      const control = refresh ? sourceSpec.controlAfterRefresh : undefined
      const plan = control === undefined && remoteComboRefreshCanAdvance(refresh, previous)
        ? props.editor.app.prepareComboRefresh(ed.tab, sourceSpec.route) : undefined
      const target = control !== undefined && ed.target.kind === 'input' ? {
        graphId: ed.target.familyOwner?.graphId ?? ed.graphId,
        nodeId: ed.target.familyOwner?.nodeId ?? ed.target.nodeId,
        inputId: ed.target.familyOwner?.valueKey ?? ed.target.valueKey,
      } : undefined
      const expected = target ? ed.tab.store.doc.graphs[target.graphId]?.nodes[target.nodeId]?.values[target.inputId] : undefined
      const generation = target ? props.editor.app.widgetValueMutationGeneration(ed.tab, target.graphId, target.nodeId, target.inputId) : undefined
      const expectedDraft = multi && control !== undefined ? draftGeneration() : undefined
      return {
        client: plan?.backend.scopedClient ?? props.editor.app.backendForTab(ed.tab).scopedClient,
        complete: (result) => {
          if (control !== undefined && target && result.length > 0) {
            const current = ed.tab.store.doc.graphs[target.graphId]?.nodes[target.nodeId]?.values[target.inputId]
            const currentGeneration = props.editor.app.widgetValueMutationGeneration(ed.tab, target.graphId, target.nodeId, target.inputId)
            if (current === expected && currentGeneration === generation && (expectedDraft === undefined || expectedDraft === draftGeneration())) {
              const selected = control === 'first' ? result[0]! : result[result.length - 1]!
              props.commitCommand(withMaterializeFrames(target.graphId, target.nodeId, ed.target.kind === 'input' ? ed.target.materialize : undefined, { command: 'node.setValue', params: { ...target, value: multi ? [selected] : selected } }), multi && ed.inRow === undefined)
            }
          } else if (refresh) return props.editor.app.completeComboRefresh(plan, result)
        },
      }
    },
  })
}

/** Choice requests keep the same authority and cancellation rules in every host. */
export function createComboChoices(props: {
  readonly spec: WidgetSpec
  readonly initial: Json | undefined
  readonly tick: WidgetEditorImplementationProps['editor']['app']['backendsTick']
  readonly client: () => RemoteSource['client']
  readonly commitPending: () => boolean
  readonly loadOnMount?: boolean
  readonly prepareLoad?: (refresh: boolean, previous: RemoteState['state'] | undefined) => {
    readonly client: RemoteSource['client']
    readonly complete: (result: readonly string[]) => unknown
  }
}) {
  const spec = props.spec
  let live = true
  let requestToken = 0
  let requestAbort: AbortController | undefined
  const choices = createPageLoad<readonly string[]>()
  const [source, setSource] = createSignal<RemoteSource>()
  const [explicitRefresh, setExplicitRefresh] = createSignal(false)
  const [completionFailure, setCompletionFailure] = createSignal<RemoteState>()
  const options = createMemo<readonly ComboOption[]>((previous = []) => {
    const kept = new Map(previous.map((option) => [option.value, option]))
    return (choices.value() ?? []).map((value) => kept.get(value) ?? { value, label: value })
  })
  const tick = spec.remote === undefined ? undefined : props.tick
  const [backendTick, setBackendTick] = createSignal(tick?.get() ?? 0)
  const unsubscribe = tick?.subscribe(setBackendTick)
  onCleanup(() => { live = false; requestAbort?.abort(); unsubscribe?.() })

  const remote = (): RemoteState | undefined => {
    backendTick()
    const current = source()
    if (!current || !spec.remote) return undefined
    const client = props.client()
    if (current.client !== client || current.route !== spec.remote.route || current.authority !== client.remoteChoiceAuthority()) return undefined
    if (completionFailure()) return completionFailure()
    const error = choices.error()
    if (choices.value() !== undefined) return {
      state: error ? 'stale' : 'ready', source: current, options: options(), refreshing: explicitRefresh() && choices.pending(),
      ...(error ? { message: failureMessage(error, 'Choices could not be loaded.') } : {}),
    }
    return error ? { state: 'unavailable', source: current, message: failureMessage(error, 'Choices could not be loaded.') }
      : { state: 'loading', source: current }
  }
  const availableOptions = (): readonly ComboOption[] => {
    const state = remote()
    const available = state?.state === 'ready' || state?.state === 'stale' ? state.options : comboOptions(spec)
    if (!spec.remote || !isComboValue(props.initial) || available.some((option) => option.value === props.initial)) return available
    return [{ value: props.initial, label: String(props.initial) }, ...available]
  }
  const load = (refresh = false): void => {
    const sourceSpec = spec.remote
    if (!sourceSpec || props.commitPending()) return
    if (!refresh && choices.pending() && remote() !== undefined) return
    const token = ++requestToken
    requestAbort?.abort()
    const abort = new AbortController()
    requestAbort = abort
    const previous = remote()
    const plan = props.prepareLoad?.(refresh, previous?.state)
    const client = plan?.client ?? props.client()
    const current = { client, route: sourceSpec.route, authority: client.remoteChoiceAuthority() }
    let received: readonly string[] | undefined
    const read = retainedPageRead(client, JSON.stringify(['remote-choices', current.authority, sourceSpec.route]), async () => {
      const result = await client.remoteChoices(sourceSpec.route, { refresh, signal: abort.signal, ...(sourceSpec.timeoutMs === undefined ? {} : { timeoutMs: sourceSpec.timeoutMs }), ...(sourceSpec.maxRetries === undefined ? {} : { maxRetries: sourceSpec.maxRetries }), ...(sourceSpec.refreshMs === undefined ? {} : { refreshMs: sourceSpec.refreshMs }) })
      if (client.remoteChoiceAuthority() !== current.authority) throw new DOMException('Choice authority changed', 'AbortError')
      received = result
      return result
    })
    const loaded = batch(() => {
      setSource(current)
      setExplicitRefresh(refresh)
      setCompletionFailure(undefined)
      return choices.load(read)
    })
    void loaded.then(() => {
      if (!live || token !== requestToken || client.remoteChoiceAuthority() !== current.authority || choices.error() || received === undefined) return
      return plan?.complete(received)
    }).catch((error: unknown) => {
      if (!live || token !== requestToken || client.remoteChoiceAuthority() !== current.authority) return
      invalidatePageReads(client)
      const message = failureMessage(error, 'Choices could not be loaded.')
      setCompletionFailure(previous?.state === 'ready' || previous?.state === 'stale'
        ? { ...previous, state: 'stale', refreshing: false, message } : { state: 'unavailable', source: current, message })
    })
  }
  if (spec.remote && props.loadOnMount !== false) load()
  return { remote, availableOptions, load, loading: choices.loading, pending: choices.pending }
}

export const createComboImplementation = (multi: boolean): Component<WidgetEditorImplementationProps> => (props) => {
  const message = useAppMessage()
  return <ComboPicker {...props} state={props.editor.ed} multi={multi}
    bindClickAway={props.editor.bindClickAway}
    engineOffReason={() => props.editor.app.engineOffReason(props.editor.ed.tab, message)}
    renderOptionsEditor={(options, onReturn) => <ComboOptionsEditor {...props} options={options.map((option) => String(option.value))} onReturn={onReturn} />}
    createRemote={(generation) => createRemoteCombo(props, multi, generation)} />
}

/** Choice editing owns its draft without requiring a canvas tab. */
export function ComboPicker(props: Omit<WidgetEditorImplementationProps, 'editor'> & {
  readonly state: Pick<WidgetEditorState, 'graphId' | 'target' | 'label' | 'spec' | 'initial'>
  readonly multi: boolean
  readonly createRemote: (draftGeneration: () => number) => ReturnType<typeof createRemoteCombo>
  readonly bindClickAway?: WidgetEditorProps['bindClickAway']
  readonly engineOffReason: () => string | undefined
  readonly renderOptionsEditor?: (options: readonly ComboOption[], onReturn: (options?: readonly string[]) => void) => JSX.Element
}) {
  const ed = props.state
  const multi = props.multi
  const spec = ed.spec!
  const remoteMulti = multi && spec.remote !== undefined
  const repeat = ed.target.kind === 'input' && ed.target.repeatPin !== undefined
  // A leaving value's choice shows the pin it gives: a list for collecting, one value for the last.
  const leavingPin = (value: string | number | boolean): { readonly color: string; readonly shape: 'circle' | 'diamond' } | undefined => {
    const pin = ed.target.kind === 'input' ? ed.target.repeatPin : undefined
    if (pin?.side !== 'out' || pin.type === undefined) return undefined
    return { color: presentedType(defaultTokens, pin.type).color, shape: value === 'last' ? 'circle' : 'diamond' }
  }
  const message = useAppMessage()
  const [query, setQuery] = createSignal('')
  const [index, setIndex] = createSignal(0)
  const [folder, setFolder] = createSignal<readonly string[]>([])
  const [values, setValues] = createSignal<string[]>(multi && Array.isArray(ed.initial) && ed.initial.every((value) => typeof value === 'string') ? [...ed.initial] : [])
  let draftGeneration = 0
  const mutateValues = (update: (current: string[]) => string[]) => { draftGeneration += 1; setValues(update) }
  let highlightSource: ComboHighlightSource = 'programmatic'
  let root: HTMLDivElement | undefined
  onCleanup(() => props.bindClickAway?.(undefined))
  const { remote, availableOptions: sourceOptions, load, loading } = props.createRemote(() => draftGeneration)
  const [authoredOptions, setAuthoredOptions] = createSignal<readonly ComboOption[]>()
  const availableOptions = () => authoredOptions() ?? sourceOptions()
  const remoteStatus = (): string | undefined => {
    const state = remote()
    if (state && 'refreshing' in state && state.refreshing) return message('choiceList.refreshing')
    if (state?.state === 'loading' || state?.state === 'unavailable') {
      const reason = props.engineOffReason()
      if (reason !== undefined) return reason
    }
    switch (remote()?.state) {
      case 'loading': return loading() ? message('choiceList.loading') : undefined
      case 'stale': return message('choiceList.refreshFailed')
      case 'unavailable': return message('choiceList.loadFailed')
      default: return undefined
    }
  }

  const entries = createMemo(() => comboMenuEntries(availableOptions(), folder(), query()))
  const window = createMemo<ComboRenderWindow, undefined>((previous) => {
    const total = entries().length
    const highlighted = index()
    if (previous !== undefined && previous.end + previous.hiddenAfter === total &&
      highlighted >= previous.start && highlighted < previous.end) return previous
    return comboRenderWindow(total, highlighted)
  }, undefined, {
    equals: (left, right) => left.start === right.start && left.end === right.end && left.hiddenAfter === right.hiddenAfter,
  })
  const [renderedEntries, setRenderedEntries] = createStore<(ReturnType<typeof comboMenuEntries>[number] & { key: string })[]>([])
  createEffect(() => setRenderedEntries(reconcile(entries().slice(window().start, window().end).map((entry) => ({
    ...entry, key: JSON.stringify(entry.kind === 'option' ? ['option', entry.option.value] : ['folder', entry.path]),
  })), { key: 'key' })))
  createEffect(() => setIndex((current) => clampComboHighlight(current, entries().length)))
  createEffect(() => { query(); folder(); index(); remote(); const source = highlightSource; queueMicrotask(() => scrollComboHighlightIntoView(root, source)) })
  const initialOptions = comboOptions(spec)
  const selected = initialOptions.find((option) => option.value === ed.initial)
  const rootFolder = selected?.folder?.split('/')[0]
  setIndex(Math.max(0, comboMenuEntries(initialOptions, [], '').findIndex((entry) => entry.kind === 'option' ? entry.option.value === ed.initial : entry.label === rootFolder)))
  let remoteHighlight = false
  createEffect(() => {
    const state = remote()
    if (state?.state !== 'ready' || remoteHighlight) return
    remoteHighlight = true
    if (query() === '') setIndex(Math.max(0, availableOptions().findIndex((option) => option.value === ed.initial)))
  })
  const openFolder = (path: readonly string[]) => { highlightSource = 'programmatic'; setFolder(path); setIndex(0) }
  const choose = (option: ComboOption) => multi
    ? mutateValues((current) => [...current, String(option.value)])
    : props.commitValue(option.value)
  const pageTo = (highlighted: number): void => {
    highlightSource = 'keyboard'
    setIndex(clampComboHighlight(highlighted, entries().length))
  }
  const onKeyDown = (event: KeyboardEvent) => {
    const list = entries()
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp' || event.key === 'Home' || event.key === 'End') {
      event.preventDefault(); highlightSource = 'keyboard'
      setIndex(event.key === 'Home' ? 0 : event.key === 'End' ? list.length - 1 : (current) => current + (event.key === 'ArrowDown' ? 1 : -1))
    } else if (event.key === 'Enter' && !event.isComposing) {
      event.preventDefault(); const entry = list[clampComboHighlight(index(), list.length)]
      if (entry?.kind === 'folder') openFolder(entry.path); else if (entry?.kind === 'option') choose(entry.option)
    } else if (event.key === 'Backspace' && query() === '' && folder().length > 0) { event.preventDefault(); openFolder(folder().slice(0, -1)) }
  }
  const clickAway = () => multi ? props.commitValue(values()) : props.close()
  const label = (value: string) => availableOptions().find((option) => option.value === value)?.label ?? value
  const oov = (value: string): 'error' | 'warning' | undefined => availableOptions().some((option) => option.value === value) ? undefined : spec.remote ? 'warning' : 'error'
  const editable = !multi && spec.remote === undefined && spec.editableOptions === true && ed.target.kind === 'input' && ed.target.optionsTarget !== undefined
  const [authoring, setAuthoring] = createSignal(false)
  createEffect(() => { if (!authoring()) props.bindClickAway?.(clickAway) })

  const retryRemote = (): boolean => remote()?.state === 'stale' || remote()?.state === 'unavailable'
  const refreshing = (): boolean => {
    const state = remote()
    return state?.state === 'loading' || (state !== undefined && 'refreshing' in state && state.refreshing)
  }

  return <Show when={!authoring()} fallback={props.renderOptionsEditor?.(availableOptions(), (options) => {
    if (options !== undefined) setAuthoredOptions(options.map((value) => ({ value, label: value })))
    setAuthoring(false)
  })}><div ref={(el) => { root = el; props.bindPopover(el); if (repeat) queueMicrotask(() => el.focus()) }} tabindex={repeat ? 0 : undefined} onKeyDown={repeat ? onKeyDown : undefined} class="widget-editor floating-surface widget-editor-popover combo-dropdown" classList={{ 'multi-combo-dropdown': multi }} data-testid={multi ? 'multi-combo-dropdown' : 'combo-dropdown'} data-repeat-choice={repeat ? '' : undefined} data-editor-target={ed.target.kind} data-remote={remote()?.state ?? 'static'} data-chip={multi ? spec.options['chip'] === true ? 'true' : spec.options['chip'] === false ? 'false' : 'absent' : undefined} data-editor-surface="popover" role="dialog" aria-label={message('choiceList.editLabel', { label: ed.label })} style={props.popoverStyle}>
    <Show when={!repeat}><props.header /></Show>
    <Show when={repeat && props.commitError()}>{(error) => <ProductNotice tone="error" testId="widget-commit-error">{error()}</ProductNotice>}</Show>
    <Show when={multi}><div class="multi-combo-values" data-testid="multi-combo-values"><For each={values()} fallback={<span class="combo-status">{message('choiceList.noneSelected')}</span>}>{(value, valueIndex) => <button type="button" class="multi-combo-value" classList={{ chip: spec.options['chip'] === true }} data-testid="multi-combo-value" data-oov={oov(value)} aria-label={message('choiceList.remove', { label: label(value) })} onClick={() => mutateValues((current) => current.filter((_item, candidate) => candidate !== valueIndex()))}>{label(value)}</button>}</For></div><ProductScrollbar /></Show>
    <Show when={!repeat}><ProductTextInput id={multi ? 'multi-combo-search-control' : 'combo-search-control'} aria-label={message('choiceList.search')} spellcheck={false} data-testid={multi ? 'multi-combo-search' : 'combo-search'} placeholder={multi && typeof spec.options['placeholder'] === 'string' ? spec.options['placeholder'] : message('choiceList.searchPlaceholder')} ref={(el) => queueMicrotask(() => el.focus())} value={query()} onInput={(event) => { highlightSource = 'keyboard'; setQuery(event.currentTarget.value); setIndex(0) }} onKeyDown={onKeyDown} /></Show>
    <div class="combo-results" classList={{ 'combo-results-fixed': remoteMulti }}>
    <Show when={folder().length > 0}><div class="combo-folder-navigation" data-testid="combo-folder-navigation"><ProductButton size="compact" aria-label={message('choiceList.parent')} onMouseDown={(event) => event.preventDefault()} onClick={() => openFolder(folder().slice(0, -1))}><Icon icon={ChevronLeft} />{message('choiceList.back')}</ProductButton><span>{folder().join(' / ')}</span></div></Show>
    <Show when={!remoteMulti && remoteStatus()}>{(status) => <div class="combo-status" data-tone={retryRemote() && !refreshing() ? 'error' : 'busy'} role="status">{status()}</div>}</Show>
    <Show when={ed.target.kind === 'local' ? ed.target.list : undefined}>{(list) => <div class="combo-status" data-tone="error" role="status" data-testid="combo-lookup-state">{message(list().state === 'stale' ? 'choiceList.refreshFailed' : list().state === 'paused' ? 'choiceList.paused' : 'choiceList.loadFailed')}</div>}</Show>
    <div class="combo-options" role="listbox" aria-label={message('choiceList.options', { label: ed.label })} aria-multiselectable={multi ? 'true' : undefined}>
      <Show when={remoteMulti && remoteStatus()}>{(status) => <div class="combo-status" data-tone={retryRemote() && !refreshing() ? 'error' : 'busy'} role="status">{status()}</div>}</Show>
      <Show when={window().hiddenBefore > 0}>
        <button type="button" class="combo-status combo-page" data-testid="combo-earlier" onMouseDown={(event) => event.preventDefault()} onClick={() => pageTo(window().start - 1)}>{message('choiceList.earlier', { count: window().hiddenBefore })}</button>
      </Show>
      <For each={renderedEntries} fallback={<Show when={!remoteStatus() && remote()?.state !== 'loading'}><div class="combo-status">{message(availableOptions().length === 0 ? 'choiceList.empty' : 'choiceList.noMatch')}</div></Show>}>
        {(entry, row) => <button type="button" classList={{ 'combo-menu-entry': true, 'combo-folder': entry.kind === 'folder', 'combo-option': entry.kind === 'option', active: window().start + row() === index(), checked: repeat && entry.kind === 'option' && entry.option.value === ed.initial }} data-testid={multi ? entry.kind === 'folder' ? 'multi-combo-folder' : 'multi-combo-option' : entry.kind === 'folder' ? 'combo-folder' : 'combo-option'} role="option" aria-selected={entry.kind === 'option' && window().start + row() === index()} aria-label={entry.kind === 'folder' ? message('choiceList.openFolder', { label: entry.label }) : undefined} onMouseEnter={() => { highlightSource = 'pointer'; setIndex(window().start + row()) }} onMouseDown={(event) => event.preventDefault()} onClick={() => entry.kind === 'folder' ? openFolder(entry.path) : choose(entry.option)}>
          <Show when={repeat}><span class="menu-check" aria-hidden="true" /></Show>
          {entry.kind === 'folder'
            ? <><Icon icon={Folder} /><span>{entry.label}</span><Icon icon={ChevronRight} /></>
            : <span class="combo-option-copy"><Show when={leavingPin(entry.option.value)} fallback={<strong>{entry.option.label}</strong>}>{(pin) =>
                <ProductSearchTypeLabel label={<strong>{entry.option.label}</strong>} direction="takes" color={pin().color} shape={pin().shape} />}</Show><Show when={entry.option.info !== undefined || (query().trim() !== '' && entry.option.folder !== undefined)}><span class="combo-option-info">{[query().trim() !== '' ? entry.option.folder : undefined, entry.option.info].filter(Boolean).join(' - ')}</span></Show></span>}
        </button>}
      </For>
      <Show when={window().hiddenAfter > 0}>
        <button type="button" class="combo-status combo-page" data-testid="combo-more" onMouseDown={(event) => event.preventDefault()} onClick={() => pageTo(window().end)}>{message('choiceList.more', { count: window().hiddenAfter })}</button>
      </Show>
    </div>
    <ProductScrollbar />
    </div>
    <Show when={!remoteMulti && !refreshing() && (spec.remote?.refreshButton === true || retryRemote() || (ed.target.kind === 'local' && ed.target.list?.retry !== undefined))}>
      <ProductActionFooter>
        <Show when={ed.target.kind === 'local' ? ed.target.list?.retry : undefined}>{(retry) => <ProductButton icon={RotateCw} size="compact" data-testid="combo-try-again" onMouseDown={(event) => event.preventDefault()} onClick={() => { retry()(); props.close() }}>{message('common.tryAgain')}</ProductButton>}</Show>
        <Show when={spec.remote?.refreshButton === true || retryRemote()}><ProductButton icon={RotateCw} labels={[message('common.tryAgain'), message('choiceList.refresh')]} size="compact" disabled={refreshing()} data-testid={multi ? 'multi-combo-refresh' : 'remote-refresh'} onMouseDown={(event) => event.preventDefault()} onClick={() => load(true)}>{message(retryRemote() ? 'common.tryAgain' : 'choiceList.refresh')}</ProductButton></Show>
      </ProductActionFooter>
    </Show>
    <Show when={editable}><ProductActionFooter><ProductButton icon={Pencil} onClick={() => setAuthoring(true)}>{message('choiceList.edit')}</ProductButton></ProductActionFooter></Show>
    <Show when={multi}><ProductActionFooter class={remoteMulti ? 'combo-action-footer' : ''} status={remoteMulti ?
      <span class="combo-refresh-place"><Show when={spec.remote?.refreshButton === true || retryRemote()}>
        <ProductButton icon={RotateCw} labels={[message('common.tryAgain'), message('choiceList.refresh')]} size="compact"
          disabled={refreshing() || props.commitPending()} data-testid="multi-combo-refresh"
          onMouseDown={(event) => event.preventDefault()} onClick={() => load(true)}>
          {message(retryRemote() ? 'common.tryAgain' : 'choiceList.refresh')}
        </ProductButton>
      </Show></span> : undefined}>
      <ProductButton size={remoteMulti ? 'compact' : 'control'} data-testid="multi-combo-cancel" onClick={props.close}><Icon icon={X} />{message('choiceList.cancel')}</ProductButton>
      <ProductButton size={remoteMulti ? 'compact' : 'control'} icon={CircleX} data-testid="multi-combo-clear" onClick={() => mutateValues(() => [])}>{message('choiceList.clear')}</ProductButton>
      <ProductButton size={remoteMulti ? 'compact' : 'control'} variant="primary" data-testid="multi-combo-apply" onClick={() => props.commitValue(values())}><Icon icon={Check} />{message('choiceList.apply')}</ProductButton>
    </ProductActionFooter></Show>
    <ProductScrollbar inside />
  </div></Show>
}
