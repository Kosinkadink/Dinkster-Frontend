import type { PanelDescriptor } from '../panels.js'
import { ProductScrollbar } from '@dinkster/ui'
import { createEffect, createSignal, onCleanup, Show } from 'solid-js'
import type { DocsDescriptor, DocsLocaleDescriptor } from '@dinkster/client'
import { t, type MessageParams } from '@dinkster/core'
import type { AppState } from '../app-state.js'
import { useSignal } from '../solid-adapter.js'
import { Markdown, type MarkdownAssets } from './Markdown.js'
import { loadDocsAssets } from './docs-assets.js'
import { parseMarkdown, type MarkdownBlock } from './markdownParser.js'
import { ProductEmptyState } from '../ProductSurfaces.js'
import { failureMessage } from '../request-failure.js'

interface LoadedHelp {
  readonly descriptor: DocsDescriptor
  readonly locale: string
  readonly page: DocsLocaleDescriptor
  readonly blocks?: readonly MarkdownBlock[]
  readonly pageError?: string
  readonly stale: boolean
  readonly fallbackFrom?: string
}

type HelpState =
  | { readonly kind: 'idle' }
  | { readonly kind: 'loading' }
  | { readonly kind: 'missing'; readonly message: string }
  | { readonly kind: 'error'; readonly message: string }
  | { readonly kind: 'loaded'; readonly value: LoadedHelp }

export function selectDocsLocale(
  descriptor: DocsDescriptor,
  requested: readonly string[],
): { readonly locale: string; readonly page: DocsLocaleDescriptor; readonly fallback: boolean } {
  const locales = Object.keys(descriptor.locales)
  const normalize = (locale: string): string => locale.toLowerCase().replaceAll('_', '-')
  for (const candidate of requested) {
    const normalized = normalize(candidate)
    const exact = locales.find((locale) => normalize(locale) === normalized)
    if (exact !== undefined) return { locale: exact, page: descriptor.locales[exact]!, fallback: false }
    const language = normalized.split('-', 1)[0]!
    const base = locales.find((locale) => normalize(locale) === language)
    if (base !== undefined) return { locale: base, page: descriptor.locales[base]!, fallback: false }
    const regional = locales.find((locale) => normalize(locale).split('-', 1)[0] === language)
    if (regional !== undefined) return { locale: regional, page: descriptor.locales[regional]!, fallback: false }
  }
  return { locale: descriptor.defaultLocale, page: descriptor.locales[descriptor.defaultLocale]!, fallback: true }
}

export function NodeHelpPanel(props: { readonly app: AppState; readonly locale: string }) {
  const request = useSignal(props.app.nodeHelpRequest)
  const [state, setState] = createSignal<HelpState>({ kind: 'idle' })
  const [assets, setAssets] = createSignal<MarkdownAssets>({})
  const message = (key: string, params?: MessageParams): string => {
    props.locale
    return t(key, params)
  }
  let generation = 0

  createEffect(() => {
    const target = request()
    const requestedLocale = props.locale
    const current = ++generation
    const abort = new AbortController()
    onCleanup(() => { generation++; abort.abort() })
    if (target === undefined) {
      setState({ kind: 'idle' })
      return
    }
    const backend = props.app.backendFor(target.backendId)
    if (backend?.protocol !== 'dinkster') {
      setState({ kind: 'missing', message: message('nodeHelp.state.disconnected') })
      return
    }
    setState({ kind: 'loading' })
    setAssets({})
    void backend.connection.listDocs({ kind: 'node', pack: target.pack, id: target.nodeType, limit: 1 })
      .then(async (page) => {
        const descriptor = page.docs.find((entry) =>
          entry.kind === 'node' && entry.pack === target.pack && entry.id === target.nodeType)
        if (generation !== current) return
        if (descriptor === undefined) {
          setState({ kind: 'missing', message: message('nodeHelp.state.missing') })
          return
        }
        const selected = selectDocsLocale(descriptor, [requestedLocale])
        const dinkster = backend.registry.get()?.resolve(target.nodeType)?.ext?.['dinkster']
        const schemaVersion = typeof dinkster === 'object' && dinkster !== null && typeof (dinkster as { version?: unknown }).version === 'number'
          ? (dinkster as { version: number }).version
          : undefined
        const loaded: LoadedHelp = {
          descriptor,
          locale: selected.locale,
          page: selected.page,
          stale: selected.page.schemaVersion !== undefined && schemaVersion !== undefined && selected.page.schemaVersion < schemaVersion,
          ...(selected.fallback ? { fallbackFrom: requestedLocale } : {}),
        }
        setState({ kind: 'loaded', value: loaded })
        void loadDocsAssets(backend.connection, descriptor.pack, selected.page.assets, abort.signal, (next) => {
          if (generation === current) setAssets(next)
        }).catch(() => { /* Cancellation stops obsolete media reads. */ })
        try {
          const markdown = await backend.connection.fetchDocsPage(descriptor.pack, selected.page.digest)
          if (generation !== current) return
          setState({ kind: 'loaded', value: { ...loaded, ...(markdown === undefined
            ? { pageError: message('nodeHelp.state.missing') } : { blocks: parseMarkdown(markdown) }) } })
        } catch (error) {
          if (generation === current) setState({ kind: 'loaded', value: { ...loaded,
            pageError: failureMessage(error, message('nodeHelp.state.error')) } })
        }
      })
      .catch((error: unknown) => {
        abort.abort()
        if (generation === current) setState({ kind: 'error', message: failureMessage(error, message('nodeHelp.state.error')) })
      })
  })

  const loadedState = (): LoadedHelp | undefined => {
    const current = state()
    return current.kind === 'loaded' ? current.value : undefined
  }

  return (
    <><div class="rail-panel-body node-help-panel" data-testid="node-help-panel">
      <Show when={state().kind === 'idle'}><ProductEmptyState class="node-help-state" title={message('nodeHelp.state.idle')} /></Show>
      <Show when={state().kind === 'loading'}><ProductEmptyState class="node-help-state" tone="loading" title={message('nodeHelp.state.loading')} /></Show>
      <Show when={state().kind === 'missing' || state().kind === 'error'}>
        <ProductEmptyState class="node-help-state" tone="error" title={(state() as Extract<HelpState, { kind: 'missing' | 'error' }>).message} />
      </Show>
      <Show when={loadedState()}>{(loaded) => (
        <article lang={loaded().locale}>
          <header class="node-help-header">
            <h1>{loaded().page.title}</h1>
            <p>{loaded().page.summary}</p>
            <Show when={loaded().fallbackFrom}>{(locale) => <p class="node-help-fallback" role="status">{message('nodeHelp.state.fallback', { locale: loaded().locale.toLowerCase().startsWith('en') ? message('settings.language.option.en') : loaded().locale, requestedLocale: locale() })}</p>}</Show>
            <Show when={loaded().stale}><p class="node-help-warning" role="status">{message('nodeHelp.state.stale')}</p></Show>
          </header>
          <Show when={loaded().blocks} fallback={<ProductEmptyState class="node-help-state"
            tone={loaded().pageError ? 'error' : 'loading'} title={loaded().pageError ?? message('nodeHelp.state.loading')} />}>
            {(blocks) => <Markdown blocks={blocks()} assets={assets()}
              playback={(source) => props.app.videoPlayback.for(JSON.stringify(['help', loaded().descriptor.pack, loaded().descriptor.id, source]))} />}
          </Show>
        </article>
      )}</Show>
    </div><ProductScrollbar /></>
  )
}

export function nodeHelpPanel(context: {
  app: AppState
  locale: () => { readonly tag: string }
}): PanelDescriptor {
  return {
    id: 'node-help',
    get title() { context.locale(); return t('nodeHelp.panel.title') },
    get description() { context.locale(); return t('nodeHelp.panel.description') },
    get ariaLabel() { context.locale(); return t('nodeHelp.panel.ariaLabel') },
    placement: 'rail',
    allowedPlacements: ['dock', 'rail', 'bottom', 'floating', 'window'],
    order: 30,
    component: () => <NodeHelpPanel app={context.app} locale={context.locale().tag} />,
  }
}
