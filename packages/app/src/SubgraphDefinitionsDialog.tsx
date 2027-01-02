import type { PanelDescriptor } from './panels.js'
import { createMemo, createSignal, For, onCleanup, Show } from 'solid-js'
import { planSubgraphDefinitionCleanup, type SubgraphDefinitionCleanupEntry } from '@dinkster/core'
import { ProductButton, ProductDisclosure, ProductIcon, ProductScrollbar, SubgraphIcon } from '@dinkster/ui'
import type { AppState } from './app-state.js'
import { ProductActionFooter } from './ProductForm.js'
import { ProductEmptyState } from './ProductSurfaces.js'
import { useSignal } from './solid-adapter.js'
import { useAppMessage } from './locale.js'

function DefinitionRow(props: {
  readonly entry: SubgraphDefinitionCleanupEntry
  readonly state: 'unreachable' | 'reachable'
  readonly definition: (id: string) => SubgraphDefinitionCleanupEntry | undefined
}) {
  const message = useAppMessage()
  return (
    <li class="subgraph-definition-row dinkster-list-row" data-definition-id={props.entry.id}>
      <div class="subgraph-definition-header">
        <span class="subgraph-definition-identity"><strong><ProductIcon icon={SubgraphIcon} />{props.entry.name}</strong><code>{props.entry.id}</code></span>
        <span class="subgraph-definition-state" data-state={props.state}>
          {message(`subgraphDefinitions.${props.state}`)}
        </span>
      </div>
      <dl class="subgraph-definition-facts">
        <div><dt>{message('subgraphDefinitions.bodyNodes')}</dt><dd>{props.entry.nodeCount}</dd></div>
        <div><dt>{message('subgraphDefinitions.occurrences')}</dt><dd>{props.entry.occurrenceCount}</dd></div>
        <div><dt>{message('subgraphDefinitions.relatedItems')}</dt><dd>{props.entry.relatedItemCount}</dd></div>
      </dl>
      <div class="subgraph-definition-dependencies">
        <span>{message('subgraphDefinitions.nested', { count: props.entry.dependencies.length })}</span>
        <Show when={props.entry.dependencies.length > 0} fallback={<span class="subgraph-definition-none">{message('subgraphDefinitions.none')}</span>}>
          <ul aria-label={message('subgraphDefinitions.nestedAria', { name: props.entry.name })}>
            <For each={props.entry.dependencies}>{(id) => <li>
              <strong><ProductIcon icon={SubgraphIcon} />{props.definition(id)?.name ?? id}</strong><code>{id}</code>
            </li>}</For>
          </ul>
        </Show>
      </div>
    </li>
  )
}

export function SubgraphDefinitionsDialog(props: { readonly app: AppState }) {
  const message = useAppMessage()
  const tab = props.app.activeTab()
  const document = tab === undefined ? undefined : useSignal(tab.store.document)
  const plan = createMemo(() => document === undefined ? undefined : planSubgraphDefinitionCleanup(document()))
  const removableNodeCount = () => plan()?.removable.reduce((total, entry) => total + entry.nodeCount, 0) ?? 0
  const removableRelatedItemCount = () => plan()?.removable.reduce((total, entry) => total + entry.relatedItemCount, 0) ?? 0
  const [applying, setApplying] = createSignal(false)
  let live = true
  onCleanup(() => { live = false })
  const removeUnused = async (): Promise<void> => {
    if (applying()) return
    const current = plan()
    const activeTab = props.app.activeTab()
    if (activeTab === undefined || activeTab !== tab || current === undefined || current.removable.length === 0) return
    setApplying(true)
    try {
      const outcome = await props.app.dispatchTo(activeTab, {
        command: 'subgraph.removeUnusedDefinitions',
        params: {
          definitionIds: current.removable.map((entry) => entry.id),
          fingerprint: current.fingerprint,
        },
      })
      if (!outcome.ok || !live || props.app.activeTab() !== activeTab || props.app.modalPanel.get() !== 'subgraph-definitions') return
      props.app.modalPanel.set('')
      props.app.showTransientStatus(
        message('subgraphDefinitions.removed', { count: current.removable.length }),
      )
    } finally {
      if (live) setApplying(false)
    }
  }

  return (
    <><div class="subgraph-definitions" data-testid="subgraph-definitions">
      <Show when={plan()} fallback={
        <div data-state="unavailable">
          <ProductEmptyState title={message('subgraphDefinitions.noWorkflow')} hint={message('subgraphDefinitions.openWorkflow')} />
        </div>
      }>
        {(current) => {
          const definition = (id: string) => [...current().removable, ...current().retained]
            .find((entry) => entry.id === id)
          return <>
          <section aria-labelledby="subgraph-cleanup-heading">
            <h2 id="subgraph-cleanup-heading">{message('subgraphDefinitions.unused')}</h2>
            <Show when={current().removable.length > 0} fallback={
              <div data-state="empty">
                <ProductEmptyState title={message('subgraphDefinitions.noUnused')} hint={message('subgraphDefinitions.allReachable')} />
              </div>
            }>
              <p class="subgraph-cleanup-intro">
                {message('subgraphDefinitions.cleanupHint')}
              </p>
              <Show when={current().removable.length > 2}>
                <p id="subgraph-unused-scroll-hint" class="subgraph-definition-list-hint">
                  {message('subgraphDefinitions.unusedHint', { count: current().removable.length })}
                </p>
              </Show>
              <ul
                class="subgraph-definition-list dinkster-list-rows"
                data-testid="unused-subgraph-list"
                aria-label={message('subgraphDefinitions.unusedAria', { count: current().removable.length })}
                aria-describedby={current().removable.length > 2 ? 'subgraph-unused-scroll-hint' : undefined}
                tabIndex={0}
              >
                <For each={current().removable}>{(entry) =>
                  <DefinitionRow entry={entry} state="unreachable" definition={definition} />
                }</For>
              </ul>
              <ProductScrollbar />
              <ProductActionFooter status={<span>
                {message('subgraphDefinitions.summary', { definitions: current().removable.length, nodes: removableNodeCount(), items: removableRelatedItemCount() })}
              </span>}>
                <ProductButton intent="remove" data-testid="confirm-subgraph-cleanup" disabled={applying()} onClick={removeUnused}>
                  {message('subgraphDefinitions.remove', { count: current().removable.length })}
                </ProductButton>
              </ProductActionFooter>
            </Show>
          </section>
          <ProductDisclosure surface="retained-definitions" title={message('subgraphDefinitions.retained', { count: current().retained.length })}>
            <Show when={current().retained.length > 0} fallback={
              <ProductEmptyState title={message('subgraphDefinitions.noRetained')} hint={message('subgraphDefinitions.noneReachable')} />
            }>
              <Show when={current().retained.length > 2}>
                <p id="subgraph-retained-scroll-hint" class="subgraph-definition-list-hint">
                  {message('subgraphDefinitions.retainedHint', { count: current().retained.length })}
                </p>
              </Show>
              <ul
                class="subgraph-definition-list dinkster-list-rows"
                aria-label={message('subgraphDefinitions.retainedAria', { count: current().retained.length })}
                aria-describedby={current().retained.length > 2 ? 'subgraph-retained-scroll-hint' : undefined}
                tabIndex={0}
              >
                <For each={current().retained}>{(entry) =>
                  <DefinitionRow entry={entry} state="reachable" definition={definition} />
                }</For>
              </ul>
              <ProductScrollbar />
            </Show>
          </ProductDisclosure>
        </>}}
      </Show>
    </div><ProductScrollbar /></>
  )
}

export function subgraphDefinitionsPanel(context: {
  message: (key: string) => string
  app: AppState
}): PanelDescriptor {
  return {
    id: 'subgraph-definitions',
    get title() { return context.message('shell.panel.subgraphDefinitions.title') },
    get description() { return context.message('shell.panel.subgraphDefinitions.description') },
    get ariaLabel() { return context.message('shell.panel.subgraphDefinitions.title') },
    placement: 'modal',
    allowedPlacements: ['modal'],
    order: 17,
    component: () => <SubgraphDefinitionsDialog app={context.app} />,
  }
}
