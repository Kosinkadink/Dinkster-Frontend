import type { Json, TypeExpr, WidgetSpec } from '@dinkster/core'
import { isComboValue, semanticDesignTokens } from '@dinkster/core'
import { defaultTokens, presentedType } from '@dinkster/canvas'
import { CanvasRowList, ProductRepeatChoiceLabel, createPageLoad, invalidatePageReads, retainedPageRead } from '@dinkster/ui'
import { batch, createMemo, createSignal, onCleanup, onMount, type Component } from 'solid-js'
import { comboOptions, remoteComboRefreshCanAdvance } from '../app-view-rows.js'
import type { ComboOption } from '../combo-search.js'
import { failureMessage } from '../request-failure.js'
import { withMaterializeFrames, type WidgetEditorImplementationProps } from '../WidgetEditorController.js'
import { InRowListImplementation } from './InRowListEditor.js'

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
              props.commitCommand(withMaterializeFrames(target.graphId, target.nodeId, ed.target.kind === 'input' ? ed.target.materialize : undefined, { command: 'node.setValue', params: { ...target, value: multi ? [selected] : selected } }), false)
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
  if (props.editor.ed.target.kind === 'input' && props.editor.ed.target.repeatPin !== undefined)
    return <RepeatChoices {...props} side={props.editor.ed.target.repeatPin.side} type={props.editor.ed.target.repeatPin.type ?? { kind: 'wildcard' }} />
  return <InRowListImplementation {...props} multiple={multi} />
}

function RepeatChoices(props: WidgetEditorImplementationProps & { readonly type: TypeExpr; readonly side: 'in' | 'out' }) {
  const ed = props.editor.ed
  const options = comboOptions(ed.spec!)
  const [highlight, setHighlight] = createSignal(Math.max(0, options.findIndex((option) => option.value === ed.initial)))
  const [width, setWidth] = createSignal(340)
  const color = presentedType(defaultTokens, props.type).color
  props.editor.bindClickAway?.(() => { if (props.commitPending()) return false; props.close(); return true })
  onCleanup(() => props.editor.bindClickAway?.(undefined))
  const pick = (index: number): void => {
    if (props.commitPending()) return
    const option = options[index]
    if (option) void props.commitValue(option.value)
  }
  return <CanvasRowList rowWidth={width()} place="right" filter={false}
    label={ed.label || props.side} inputLabel={ed.label || props.side} query="" onQuery={() => {}}
    ref={(element) => {
      element.classList.add('widget-in-row-field')
      props.bindPopover(element)
      onMount(() => {
        const layer = element.closest<HTMLElement>('.widget-popover-layer')
        const measure = (): void => {
          const margin = semanticDesignTokens.space[4] * 2
          const available = layer && layer.clientWidth > margin ? layer.clientWidth : window.innerWidth
          setWidth(Math.min(340, Math.max(0, available - margin)))
        }
        const observer = new ResizeObserver(measure)
        if (layer) observer.observe(layer)
        window.addEventListener('resize', measure)
        onCleanup(() => { observer.disconnect(); window.removeEventListener('resize', measure) })
        measure()
        element.querySelector<HTMLElement>('[role="combobox"]')?.focus()
      })
    }}
    options={options.map((option) => ({ key: String(option.value), label: option.label, saved: option.value === ed.initial,
      labelContent: <ProductRepeatChoiceLabel value={String(option.value)} label={option.label} color={color}
        shape={option.value === 'last' || option.value === 'element' ? 'circle' : 'diamond'} /> }))}
    highlight={highlight()} onHighlight={setHighlight} onPick={pick} frozen={props.commitPending()}
    {...(props.commitError() === undefined ? {} : { status: { tone: 'error' as const, text: props.commitError()! } })}
    onKeyDown={(event) => {
      if (event.isComposing) return
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp' || event.key === 'Home' || event.key === 'End') {
        event.preventDefault()
        setHighlight((current) => event.key === 'Home' ? 0 : event.key === 'End' ? options.length - 1
          : Math.max(0, Math.min(options.length - 1, current + (event.key === 'ArrowDown' ? 1 : -1))))
      } else if (event.key === 'Enter') { event.preventDefault(); pick(highlight()) }
      else if (event.key === 'Escape' || event.key === 'Tab') { event.preventDefault(); props.close() }
    }} />
}
