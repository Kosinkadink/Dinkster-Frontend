import { createEffect, createMemo, createSignal, For, onCleanup, Show } from 'solid-js'
import { ChevronDown, ChevronUp, X } from 'lucide-solid'
import { modelProfileOffer } from '@dinkster/core'
import type { SceneNode } from '@dinkster/canvas'
import { productGeometry } from '@dinkster/ui'
import { currentGraphId, isReadOnlyTab, type AppState, type Tab } from './app-state.js'
import { ProductButton } from './ProductControls.js'
import { useAppMessage } from './locale.js'

type Target = { graphId: string; nodeId: string; family: string }

export function ModelProfileSuggestions(props: {
  app: AppState; tab: Tab | undefined; revision: number
  painted: (id: string) => SceneNode | undefined
  viewport: { x: number; y: number; scale: number }
}) {
  const message = useAppMessage()
  const [targets, setTargets] = createSignal<Target[]>([])
  createEffect(() => {
    const tab = props.tab
    if (!tab) return
    const store = tab.store
    const stop = store.onOp(op => {
      if (op.actorId !== store.actorId || op.origin.startsWith('session.') || op.origin === 'history.replay') return
      for (const { op: kind, path } of op.patch) {
        if (kind !== 'replace' || path[0] !== 'graphs' || path[2] !== 'nodes' || path[4] !== 'modelProfile' || path[5] !== 'family') continue
        const graphId = String(path[1]), nodeId = String(path[3])
        const resolve = props.app.registryForTab(tab)?.resolve
        const offer = resolve && modelProfileOffer(store.doc, resolve, { graphId, nodeId })
        setTargets(previous => {
          const others = previous.filter(item => item.graphId !== graphId || item.nodeId !== nodeId)
          return offer ? [...others, offer] : others
        })
      }
    })
    onCleanup(() => { stop(); setTargets([]) })
  })
  return <For each={targets()}>{target => {
    const [expanded, setExpanded] = createSignal(false)
    const dismiss = () => setTargets(items => items.filter(item => item !== target))
    const offer = createMemo(() => {
      void props.revision
      const tab = props.tab
      if (!tab || isReadOnlyTab(tab) || currentGraphId(tab) !== target.graphId) return
      const resolve = props.app.registryForTab(tab)?.resolve
      const current = resolve && modelProfileOffer(tab.store.doc, resolve, target)
      return current?.family === target.family ? current : undefined
    })
    return <Show when={offer() && props.painted(target.nodeId)}>{node => (
      <div class="model-profile-suggestion" data-testid="model-profile-offer"
        ref={element => productGeometry(element, () => {
          const { x, y, scale } = props.viewport
          const { layout, x: left, y: top } = node()
          return { left: `${x + left * scale}px`, top: `${y + (top + layout.height) * scale}px`, width: `${layout.width * scale}px` }
        })}>
        <div class="model-profile-heading">
          <ProductButton size="compact" variant="ghost" icon={expanded() ? ChevronUp : ChevronDown}
            aria-expanded={expanded()} onClick={() => setExpanded(value => !value)}>
            {message('modelProfile.title', { family: target.family })}
          </ProductButton>
          <ProductButton size="compact" variant="ghost" icon={X} aria-label={message('common.close')} onClick={dismiss} />
        </div>
        <Show when={expanded()}>
          <For each={Object.entries(offer()?.values ?? {})}>{([name, value]) => (
            <div class="model-profile-field"><span>{name}</span><span>{String(value)}</span></div>
          )}</For>
          <ProductButton size="compact" onClick={() => {
            const current = offer()
            if (props.tab && current) void props.app.dispatchTo(props.tab, { command: 'node.applyModelProfile', params: current })
            dismiss()
          }}>{message('modelProfile.apply')}</ProductButton>
        </Show>
      </div>
    )}</Show>
  }}</For>
}
