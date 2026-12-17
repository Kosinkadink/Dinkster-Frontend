import type { Json, WidgetSpec } from '@dinkster/core'
import { isComboValue, t } from '@dinkster/core'
import { createPageLoad } from '@dinkster/ui'
import { dataRead, dataChanged } from '../data-invalidation.js'
import { batch, createMemo, createSignal, onCleanup, type Component } from 'solid-js'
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
      ...(error ? { message: failureMessage(error, t('request.choicesLoadFailed')) } : {}),
    }
    return error ? { state: 'unavailable', source: current, message: failureMessage(error, t('request.choicesLoadFailed')) }
      : { state: 'loading', source: current }
  }
  const availableOptions = (): readonly ComboOption[] => {
    const state = remote()
    const available = state?.state === 'ready' || state?.state === 'stale' ? state.options : comboOptions(spec)
    if (!spec.remote || !isComboValue(props.initial) || available.some((option) => option.value === props.initial)) return available
    return [{ value: props.initial, label: String(props.initial) }, ...available]
  }
  const load = (refresh = false) => {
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
    const read = dataRead(client, 'remote-choices', [current.authority, sourceSpec.route], async () => {
      const result = await client.remoteChoices(sourceSpec.route, { refresh, signal: abort.signal, ...(sourceSpec.timeoutMs === undefined ? {} : { timeoutMs: sourceSpec.timeoutMs }), ...(sourceSpec.maxRetries === undefined ? {} : { maxRetries: sourceSpec.maxRetries }), ...(sourceSpec.refreshMs === undefined ? {} : { refreshMs: sourceSpec.refreshMs }) })
      if (client.remoteChoiceAuthority() !== current.authority) throw new DOMException('Choice authority changed', 'AbortError')
      received = result
      return result
    }, { live: false })
    const loaded = batch(() => {
      setSource(current)
      setExplicitRefresh(refresh)
      setCompletionFailure(undefined)
      return choices.load(read)
    })
    return loaded.then(() => {
      if (!live || token !== requestToken || client.remoteChoiceAuthority() !== current.authority || choices.error() || received === undefined) return
      return plan?.complete(received)
    }).catch((error: unknown) => {
      if (!live || token !== requestToken || client.remoteChoiceAuthority() !== current.authority) return
      dataChanged(client, 'remote-choices')
      const message = failureMessage(error, t('request.choicesLoadFailed'))
      setCompletionFailure(previous?.state === 'ready' || previous?.state === 'stale'
        ? { ...previous, state: 'stale', refreshing: false, message } : { state: 'unavailable', source: current, message })
    })
  }
  if (spec.remote && props.loadOnMount !== false) load()
  return { remote, availableOptions, load, loading: choices.loading, pending: choices.pending }
}

export const createComboImplementation = (multi: boolean): Component<WidgetEditorImplementationProps> => (props) => {
  return <InRowListImplementation {...props} multiple={multi} />
}
