import { jsonSameValue, type Json } from '@dinkster/core'
import { LOADING_CHOICE_VALUE } from '@dinkster/core/display-tokens'
import { ProductFieldError, ProductSelect } from '@dinkster/ui'
import { Show, createMemo, createSignal, onCleanup } from 'solid-js'
import type { AppState, Backend } from './app-state.js'
import type { ParamRow } from './app-view-rows.js'
import { createComboChoices } from './editors/ComboEditorImplementation.js'
import { useAppMessage } from './locale.js'

interface ExposedMultiChoiceProps {
  readonly app: AppState
  readonly row: Extract<ParamRow, { kind: 'live' }>
  readonly backend: Backend
  readonly labelId: string
  readonly captureCurrent: () => () => boolean
  readonly onCommit: (value: Json, stillWanted: () => boolean) => Promise<boolean>
}

export function ExposedMultiChoiceField(props: ExposedMultiChoiceProps) {
  const message = useAppMessage()
  const [error, setError] = createSignal<string>()
  const [pending, setPending] = createSignal(false)
  let live = true
  let sessionCurrent = () => false
  onCleanup(() => { live = false })
  const capture = (stillWanted: () => boolean) => {
    const row = props.row
    const backend = props.backend
    const authority = backend.scopedClient.remoteChoiceAuthority()
    const captured = props.captureCurrent()
    return () => live && stillWanted() && captured() && props.row === row && props.backend === backend &&
      backend.scopedClient.remoteChoiceAuthority() === authority
  }
  const commit = async (value: Json, current: () => boolean) => {
    if (pending() || !current()) return false
    setError(undefined)
    setPending(true)
    try {
      return await props.onCommit(value, current)
    } catch (reason) {
      if (current()) setError(reason instanceof Error ? reason.message : String(reason))
      return false
    } finally { if (live) setPending(false) }
  }
  // Elaborating a saved value can clone its unchanged spec; keep the loaded list.
  const spec = createMemo(() => props.row.spec!, undefined, {
    equals: (previous, next) => JSON.stringify(previous) === JSON.stringify(next),
  })
  const choices = createMemo(() => createComboChoices({
    spec: spec(), initial: undefined, tick: props.app.backendsTick,
    client: () => props.backend.scopedClient, commitPending: pending, loadOnMount: false,
    prepareLoad: (refresh) => {
      const current = capture(sessionCurrent)
      const control = refresh ? spec().remote?.controlAfterRefresh : undefined
      return { client: props.backend.scopedClient, complete: (result) => {
        if (control !== undefined && result.length > 0 && current())
          return commit([control === 'first' ? result[0]! : result[result.length - 1]!], current)
      } }
    },
  }))
  const values = (): Json[] => Array.isArray(props.row.value) ? props.row.value : []
  const options = () => choices().availableOptions()
  const refreshing = () => {
    const state = choices().remote()
    return state?.state === 'loading' || (state !== undefined && 'refreshing' in state && state.refreshing)
  }
  const failed = () => {
    const state = choices().remote()
    return state?.state === 'stale' || state?.state === 'unavailable'
  }
  const readError = () => {
    const state = choices().remote()
    return spec().remote?.refreshButton !== true && (state?.state === 'stale' || state?.state === 'unavailable') ? state.message : undefined
  }
  return <>
    <ProductSelect data-select-context="app-view-control" data-testid="exposed-multi-choice"
      aria-labelledby={props.labelId} placeholder={message('choiceList.noneSelected')}
      selectedValues={values().map((value) => JSON.stringify(value))}
      selectedLabel={values().map((value) => options().find((option) => jsonSameValue(option.value, value))?.label ?? String(value)).join(', ') || message('choiceList.noneSelected')}
      options={choices().remote()?.state === 'loading'
        ? [{ value: LOADING_CHOICE_VALUE, label: message('choiceList.loading'), disabled: true }]
        : options().map((option) => ({ value: JSON.stringify(option.value), label: option.label }))}
      onOpen={spec().remote ? (current) => { sessionCurrent = current; choices().load() } : undefined}
      refresh={spec().remote?.refreshButton === true ? {
        label: message('choiceList.refresh'), pendingLabel: message('choiceList.refreshRowPending'), errorLabel: message('choiceList.refreshRowError'),
        pending: refreshing(), error: failed(), onRefresh: () => choices().load(true),
      } : undefined}
      onSelectAsync={(encoded, stillWanted) => {
        const current = capture(stillWanted)
        const value = JSON.parse(encoded) as Json
        const selected = values()
        const next = selected.some((item) => jsonSameValue(item, value))
          ? selected.filter((item) => !jsonSameValue(item, value)) : [...selected, value]
        return commit(next, current)
      }} />
    <Show when={error() ?? readError()}>{(text) => <ProductFieldError>{text()}</ProductFieldError>}</Show>
  </>
}
