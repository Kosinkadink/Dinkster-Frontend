import { createEffect, createSignal, onCleanup, Show } from 'solid-js'
import { modelProfileOffer } from '@dinkster/core'
import { ProductConfirmationDialog } from '@dinkster/ui'
import type { AppState, Tab } from './app-state.js'
import { useAppMessage } from './locale.js'

type Offer = NonNullable<ReturnType<typeof modelProfileOffer>>

export function ModelProfileDialog(props: { app: AppState; tab: Tab | undefined }) {
  const message = useAppMessage()
  const [offers, setOffers] = createSignal<Offer[]>([])
  createEffect(() => {
    const tab = props.tab
    if (!tab) return
    const store = tab.store
    const stop = store.onOp(op => {
      if (op.actorId !== store.actorId || op.origin.startsWith('session.') || op.origin === 'history.replay') return
      for (const { op: kind, path } of op.patch) {
        if (kind !== 'replace' || path[0] !== 'graphs' || path[2] !== 'nodes' || path[4] !== 'modelProfile' || path[5] !== 'family') continue
        const resolver = props.app.registryForTab(tab)?.resolve
        if (!resolver) continue
        const offer = modelProfileOffer(store.doc, resolver, { graphId: String(path[1]), nodeId: String(path[3]) })
        if (offer) setOffers(queue => [...queue, offer])
      }
    })
    onCleanup(() => { stop(); setOffers([]) })
  })
  const dismiss = () => setOffers(queue => queue.slice(1))
  return <Show when={offers()[0]} keyed>{offer => (
    <ProductConfirmationDialog testId="model-profile-offer" intent="neutral"
      title={message('modelProfile.title', { family: offer.family })}
      consequence={message('modelProfile.description')}
      items={Object.entries(offer.values).map(([name, value]) => ({ name, outcome: String(value) }))}
      actionLabel={message('modelProfile.apply')} onCancel={dismiss}
      onConfirm={() => {
        if (props.tab) void props.app.dispatchTo(props.tab, { command: 'node.applyModelProfile', params: offer })
        dismiss()
      }} />
  )}</Show>
}
