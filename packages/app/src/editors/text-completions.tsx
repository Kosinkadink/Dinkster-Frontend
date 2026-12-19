import { createEffect, createMemo, createSignal, onCleanup, onMount, Show, untrack } from 'solid-js'
import { widgetValueOf } from '@dinkster/core'
import type {
  TextCompletion,
  TextWidgetEditorContext,
  TextWidgetEditorExtension,
} from '@dinkster/widgets'
import { textCompletionSourceAt } from '@dinkster/widgets'
import {
  createProductSuggestionInteraction,
  ProductSuggestions,
  type ProductSuggestionItem,
  type ProductSuggestionsState,
} from '@dinkster/ui'
import type { WidgetEditorProps } from '../WidgetEditorController.js'
import { useAppMessage } from '../locale.js'

interface CompletionEntry extends ProductSuggestionItem {
  readonly completion: TextCompletion
  readonly provider?: TextWidgetEditorExtension
}

interface CompletionContext {
  readonly text: string
  readonly caret: number
  readonly isCurrent?: () => boolean
  readonly failure?: string
}

type CompletionSession =
  | { readonly status: 'idle' }
  | (CompletionContext & { readonly status: 'loading' })
  | (CompletionContext & { readonly status: 'error'; readonly message: string })
  | (CompletionContext & { readonly status: 'ready'; readonly entries: readonly CompletionEntry[] })

export type TextControl = HTMLInputElement | HTMLTextAreaElement

/**
 * The suggestion list from the field's declaration and registered extensions. Shared
 * by the card and the field open in its row. `isLive` is false once the
 * editor is closed, so a late result is dropped. `onAccepted` runs after a
 * picked suggestion is written into the control.
 */
export function createTextCompletions(host: WidgetEditorProps, isLive: () => boolean, onAccepted?: (control: TextControl) => void) {
  const message = useAppMessage()
  const ed = host.ed
  const text = ed.spec !== undefined && widgetValueOf(ed.spec) === 'text'
  const [session, setSession] = createSignal<CompletionSession>({ status: 'idle' })
  const [request, setRequest] = createSignal<{ textarea: TextControl; trigger: string }>()
  const [backendTick, setBackendTick] = createSignal(host.app.backendsTick.get())
  const unsubscribe = host.app.backendsTick.subscribe(setBackendTick)
  onCleanup(unsubscribe)
  const currentSession = (): CompletionSession => {
    backendTick()
    const state = session()
    return state.status !== 'idle' && state.isCurrent?.() === false ? { status: 'idle' } : state
  }
  const entries = createMemo<readonly CompletionEntry[]>((previous = []) => {
    const state = currentSession()
    const kept = new Map(previous.map((entry) => [entry.id, entry]))
    return state.status === 'ready' ? state.entries.map((entry) => {
      const before = kept.get(entry.id)
      return before && before.provider === entry.provider && JSON.stringify(before.completion) === JSON.stringify(entry.completion) ? before : entry
    }) : []
  })
  const open = () => currentSession().status !== 'idle'
  const surfaceState = createMemo<ProductSuggestionsState<CompletionEntry>>(() => {
    const state = currentSession()
    if (state.status === 'loading') return { status: 'loading' }
    if (state.status === 'ready') return entries().length === 0 ? { status: 'empty' } : { status: 'ready', items: entries() }
    if (state.status === 'error') return { status: 'error', message: state.message }
    return { status: 'empty' }
  })
  const interaction = createProductSuggestionInteraction<CompletionEntry>()
  let controller: AbortController | undefined
  let serial = 0
  let completionAnchor: TextControl | undefined
  let placeAt: (() => HTMLElement | null) | undefined

  const completionContext = (): TextWidgetEditorContext | undefined => {
    if (!text || ed.spec === undefined || ed.target.kind !== 'input') return undefined
    const owner = ed.target.familyOwner
    const graphId = owner?.graphId ?? ed.graphId
    const nodeId = owner?.nodeId ?? ed.target.nodeId
    const inputId = owner?.valueKey ?? ed.target.valueKey
    const node = ed.tab.store.doc.graphs[graphId]?.nodes[nodeId]
    if (node === undefined) return undefined
    const spec = ed.lookups?.current()?.spec ?? ed.spec
    return {
      graphId, nodeId, inputId, nodeType: node.type, spec,
    }
  }
  const closeCompletions = (): void => {
    serial += 1; controller?.abort(); controller = undefined
    setRequest(undefined)
    setSession({ status: 'idle' }); interaction.reset()
  }
  onMount(() => { if (text && typeof ed.initial === 'string') host.previewValue?.(ed.initial) })
  onCleanup(() => { closeCompletions(); host.previewValue?.(undefined) })

  const complete = (textarea: TextControl, trigger: string): void => {
    const context = completionContext()
    if (context === undefined) { closeCompletions(); return }
    controller?.abort(); controller = new AbortController()
    const text = textarea.value
    const caret = textarea.selectionStart ?? text.length
    const providers = host.app.textEditorExtensionRegistry.providersFor(context)
    if (providers.length === 0) { closeCompletions(); return }
    const currentController = controller
    const requestSerial = ++serial
    const backend = host.app.backendForTab(ed.tab)
    const authority = backend.scopedClient?.remoteChoiceAuthority()
    const isCurrent = () => host.app.backendForTab(ed.tab) === backend && backend.scopedClient?.remoteChoiceAuthority() === authority
    const stateContext = { text, caret, isCurrent }
    const match = textCompletionSourceAt({ ...context, text, caret })
    const looked = match === undefined ? undefined : ed.lookups?.current()?.looked[`completion:${match.index}`]
    if (looked?.state === 'loading' || looked?.state === 'waiting' || (looked?.state === 'paused' && !looked.kept)) {
      setSession({ status: 'loading', ...stateContext }); return
    }
    if (looked?.state === 'unavailable' || looked?.state === 'off') {
      setSession({ status: 'error', message: message('canvas.lookup.couldNotRefresh'), ...stateContext }); return
    }
    const results = providers.map((provider) => {
      const failed = (reason: unknown): readonly TextCompletion[] => {
        if (!currentController.signal.aborted) console.error(`text editor extension '${provider.id}' completion failed`, reason)
        return []
      }
      try {
        const result = provider.complete({ ...context, text, caret, trigger, signal: currentController.signal })
        return Array.isArray(result) ? result : Promise.resolve(result).catch(failed)
      } catch (reason) { return failed(reason) }
    })
    const publish = (results: readonly (readonly TextCompletion[])[]): void => {
      if (currentController.signal.aborted || requestSerial !== serial || !isLive()) return
      if (!isCurrent() || textarea.value !== text || (textarea.selectionStart ?? textarea.value.length) !== caret) {
        setSession({ status: 'idle' }); return
      }
      const active = new Set(host.app.textEditorExtensionRegistry.providersFor(context))
      const entries = results.flatMap((completions, index) => {
        const provider = providers[index]!
        return active.has(provider) ? completions.filter((completion) => text.slice(completion.replacement.start, completion.replacement.end) !== completion.replacement.text)
          .map((completion) => ({ id: `${provider.id}:${completion.id}`, label: completion.label, ...(completion.detail === undefined ? {} : { detail: completion.detail }), completion, provider })) : []
      })
      setSession(entries.length === 0 && match === undefined ? { status: 'idle' } : {
        status: 'ready', entries, ...stateContext,
        ...(looked?.state === 'stale' ? { failure: message('canvas.lookup.couldNotRefresh') } : {}),
      })
    }
    if (results.every(Array.isArray)) publish(results)
    else {
      setSession({ status: 'loading', ...stateContext })
      void Promise.all(results).then(publish)
    }
  }

  createEffect(() => {
    const pending = request()
    ed.lookups?.current()
    if (pending !== undefined) untrack(() => complete(pending.textarea, pending.trigger))
  })
  const requestCompletions = (textarea: TextControl, trigger: string): void => { setRequest({ textarea, trigger }) }

  const accept = (textarea: TextControl, entry: CompletionEntry): void => {
    const state = currentSession()
    const context = completionContext()
    if (state.status !== 'ready' || textarea.value !== state.text || (textarea.selectionStart ?? textarea.value.length) !== state.caret || state.isCurrent?.() === false ||
      (entry.provider !== undefined && (context === undefined || !host.app.textEditorExtensionRegistry.providersFor(context).includes(entry.provider)))) { closeCompletions(); return }
    const { start, end, text } = entry.completion.replacement
    if (!Number.isInteger(start) || !Number.isInteger(end) || start < 0 || end < start || end > textarea.value.length) { closeCompletions(); return }
    textarea.value = `${textarea.value.slice(0, start)}${text}${textarea.value.slice(end)}`
    textarea.setSelectionRange(start + text.length, start + text.length)
    closeCompletions()
    onAccepted?.(textarea)
    host.previewValue?.(textarea.value)
  }

  const completionHandlers = {
    input: (event: InputEvent & { currentTarget: TextControl }) => {
      host.previewValue?.(event.currentTarget.value)
      requestCompletions(event.currentTarget, typeof event.data === 'string' ? event.data : event.currentTarget.value.at((event.currentTarget.selectionStart ?? 0) - 1) ?? '')
    },
  }
  const alert = () => {
    const state = currentSession()
    return state.status !== 'idle' && state.failure ? { id: `${interaction.statusId}-error`, message: state.failure } : undefined
  }
  const Suggestions = () => <Show when={open() && completionAnchor !== undefined}><ProductSuggestions ariaLabel={message('widgetEditor.textSuggestions')} anchor={placeAt?.() ?? completionAnchor!} {...(host.boundary === undefined ? {} : { boundary: host.boundary })} alert={alert()} state={surfaceState()} interaction={interaction} onAccept={(entry) => accept(completionAnchor!, entry)} /></Show>
  const completionKeyDown = (event: KeyboardEvent & { currentTarget: TextControl }): boolean => interaction.onKeyDown(event, entries(), event.currentTarget, (entry) => accept(event.currentTarget, entry), closeCompletions)
  return {
    open,
    entries,
    interaction,
    /** The control picked suggestions go into; `place` is what the list is placed against, the control by default. */
    anchor: (element: TextControl, place?: () => HTMLElement | null): void => { completionAnchor = element; placeAt = place },
    requestCompletions,
    completionHandlers,
    completionKeyDown,
    closeCompletions,
    Suggestions,
  }
}
