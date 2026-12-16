import { createEffect, createMemo, createRoot, createSignal, onCleanup, onMount, Show } from 'solid-js'
import { elabInputsOf, elaborateInterface, isMathExpressionGrammar } from '@dinkster/core'
import type {
  TextCompletion,
  TextCompletionInventoryLoadingState,
  TextCompletionInventoryRequestHandle,
  TextCompletionInventorySettledState,
  TextWidgetEditorContext,
  TextWidgetEditorExtension,
} from '@dinkster/widgets'
import { stringKind } from '@dinkster/widgets'
import {
  createPageLoad,
  createProductSuggestionInteraction,
  ProductSuggestions,
  type PageReadKey,
  type ProductSuggestionItem,
  type ProductSuggestionsState,
} from '@dinkster/ui'
import type { WidgetEditorProps } from '../WidgetEditorController.js'
import { dataRead } from '../data-invalidation.js'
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

type ReadyInventory = Extract<TextCompletionInventorySettledState, { readonly status: 'ready' }>
type CompletionSession =
  | { readonly status: 'idle' }
  | (CompletionContext & Exclude<TextCompletionInventoryLoadingState | TextCompletionInventorySettledState, ReadyInventory>)
  | (CompletionContext & Omit<ReadyInventory, 'items'> & { readonly entries: readonly CompletionEntry[] })

export type TextControl = HTMLInputElement | HTMLTextAreaElement

/**
 * The suggestion list of a text editor: embeddings and LoRAs from the live
 * inventory, or the text editor extensions registered for the field. Shared
 * by the card and the field open in its row. `isLive` is false once the
 * editor is closed, so a late result is dropped. `onAccepted` runs after a
 * picked suggestion is written into the control.
 */
export function createTextCompletions(host: WidgetEditorProps, isLive: () => boolean, onAccepted?: (control: TextControl) => void) {
  const message = useAppMessage()
  const ed = host.ed
  const text = ed.spec?.widgetType === stringKind.type
  const [session, setSession] = createSignal<CompletionSession>({ status: 'idle' })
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
    if (state.status === 'ready') return { status: 'ready', items: entries() }
    if (state.status === 'error') return { status: 'error', message: state.message }
    return { status: 'empty' }
  })
  const interaction = createProductSuggestionInteraction<CompletionEntry>()
  let controller: AbortController | undefined
  let disposeRead: (() => void) | undefined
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
    let spec = ed.spec
    const schema = host.app.registryForTab(ed.tab)?.resolve(node.type)
    if (schema?.mirror?.kind === 'expression' && isMathExpressionGrammar(schema.mirror.grammarVersion) &&
      inputId === 'expression' && spec.textCompletions !== undefined) {
      const names = new Set(elabInputsOf(elaborateInterface(schema, node, undefined, { promoteGhosts: false }))
        .flatMap((input) => input.apiName === undefined ? [] : [input.apiName.split('.').at(-1)]))
      spec = { ...spec, textCompletions: { items: spec.textCompletions.items.filter((item) =>
        !/^[a-z]$/.test(item.value) || names.has(item.value)) } }
    }
    return {
      graphId, nodeId, inputId, nodeType: node.type, spec,
    }
  }
  const closeCompletions = (): void => {
    serial += 1; controller?.abort(); controller = undefined
    disposeRead?.(); disposeRead = undefined
    setSession({ status: 'idle' }); interaction.reset()
  }
  onMount(() => { if (text && typeof ed.initial === 'string') host.previewValue?.(ed.initial) })
  onCleanup(() => { closeCompletions(); host.previewValue?.(undefined) })

  const openSession = (handle: TextCompletionInventoryRequestHandle, request: CompletionContext & { textarea: TextControl; providerByCompletion?: ReadonlyMap<TextCompletion, TextWidgetEditorExtension>; cache?: PageReadKey }): void => {
    const requestSerial = ++serial
    const context = { text: request.text, caret: request.caret, ...(request.isCurrent === undefined ? {} : { isCurrent: request.isCurrent }) }
    disposeRead?.()
    interaction.reset()
    const publish = (settled: TextCompletionInventorySettledState | undefined, failure?: string): void => {
      if (!isLive() || requestSerial !== serial) return
      if (request.textarea.value !== request.text || (request.textarea.selectionStart ?? request.textarea.value.length) !== request.caret || request.isCurrent?.() === false || settled === undefined) {
        setSession({ status: 'idle' }); return
      }
      if (settled.status === 'ready') {
        const found = [...settled.items].sort((a, b) => a.sourceOrder - b.sourceOrder)
          .filter((item) => item.filterText.startsWith(settled.query) &&
            request.text.slice(item.completion.replacement.start, item.completion.replacement.end) !== item.completion.replacement.text).map(({ completion }) => {
            const provider = request.providerByCompletion?.get(completion)
            return { id: provider === undefined ? `inventory:${completion.id}` : `${provider.id}:${completion.id}`, label: completion.label, ...(completion.detail === undefined ? {} : { detail: completion.detail }), completion, ...(provider === undefined ? {} : { provider }) }
          })
        setSession(found.length === 0 ? { status: 'idle' } : { status: 'ready', scopeId: settled.scopeId, query: settled.query, ...context, entries: found, ...(failure ? { failure } : {}) })
      } else setSession({ ...settled, ...context })
    }
    const cache = request.cache
    if (!cache) {
      setSession({ ...handle.loading, ...context })
      void handle.settled.then(publish)
      return
    }
    createRoot((dispose) => {
      disposeRead = dispose
      const load = createPageLoad<TextCompletionInventorySettledState>()
      const read = async (): Promise<TextCompletionInventorySettledState> => {
        const settled = await handle.settled
        if (settled === undefined || request.isCurrent?.() === false) throw new DOMException('Suggestion request retired', 'AbortError')
        if (settled.status === 'error') throw new Error('Suggestions could not be loaded.')
        return settled
      }
      void load.load(dataRead(cache.owner, 'text-inventory', [cache.key], read, { live: false }))
      createEffect(() => {
        if (!isLive() || requestSerial !== serial) return
        if (request.textarea.value !== request.text || (request.textarea.selectionStart ?? request.textarea.value.length) !== request.caret || request.isCurrent?.() === false) {
          setSession({ status: 'idle' }); return
        }
        const settled = load.value()
        if (settled === undefined) {
          setSession(load.error() ? { ...handle.loading, ...context, status: 'error', message: 'Suggestions could not be loaded.' }
            : load.loading() ? { ...handle.loading, ...context } : { status: 'idle' })
          return
        }
        publish(settled, load.error() ? 'Suggestions could not be loaded.' : undefined)
      })
    })
  }

  const requestCompletions = (textarea: TextControl, trigger: string): void => {
    const context = completionContext()
    if (context === undefined) return
    controller?.abort(); controller = new AbortController()
    const text = textarea.value
    const caret = textarea.selectionStart ?? text.length
    const inventory = host.app.liveEmbeddingAndLoraInventory.load({ text, caret, signal: controller.signal })
    if (inventory !== undefined) {
      openSession(inventory, { textarea, text, caret,
        cache: { owner: host.app, key: JSON.stringify(['text-inventory', inventory.loading.scopeId, text, caret]) },
        isCurrent: () => host.app.liveEmbeddingAndLoraInventory.isScopeCurrent(inventory.loading.scopeId) })
      return
    }
    const providers = host.app.textEditorExtensionRegistry.providersFor(context)
    if (providers.length === 0) { closeCompletions(); return }
    const currentController = controller
    const providerMap = new Map<TextCompletion, TextWidgetEditorExtension>()
    const scopeId = `text-editor-extensions:${providers.map((provider) => provider.id).join(',')}`
    const settled = Promise.all(providers.map(async (provider) => {
      try { return await provider.complete({ ...context, text, caret, trigger, signal: currentController.signal }) }
      catch (reason) { if (!currentController.signal.aborted) console.error(`text editor extension '${provider.id}' completion failed`, reason); return [] }
    })).then((results): TextCompletionInventorySettledState | undefined => {
      if (currentController.signal.aborted) return undefined
      const active = new Set(host.app.textEditorExtensionRegistry.providersFor(context))
      let sourceOrder = 0
      const items = results.flatMap((completions, index) => active.has(providers[index]!) ? completions.map((completion) => {
        providerMap.set(completion, providers[index]!)
        return { completion, filterText: completion.label.normalize('NFKC').toLocaleLowerCase(), sourceOrder: sourceOrder++ }
      }) : [])
      return items.length === 0 ? undefined : { status: 'ready', scopeId, query: '', items }
    })
    openSession({ loading: { status: 'loading', scopeId, query: '' }, settled }, { textarea, text, caret, providerByCompletion: providerMap })
  }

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
