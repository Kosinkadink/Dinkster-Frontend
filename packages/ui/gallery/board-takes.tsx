import { BoardStore, emptyBoard, jsonSameValue, type BoardCardItem, type BoardMediaItem } from '@dinkster/core'
import { createSignal, onCleanup, Show } from 'solid-js'
import { ProductBoard, ProductBoardCard, ProductBoardResultBar, ProductSection } from '../src/index.js'
import { ExecutedImageViewer } from '../../app/src/ExecutedImageViewer.js'

/** Fixed saved takes exercise selection and restore without simulating generation. */
export function BoardTakesGallery() {
  const store = new BoardStore(emptyBoard())
  const [document, setDocument] = createSignal(store.doc)
  onCleanup(store.document.subscribe(setDocument))
  const [compare, setCompare] = createSignal<readonly BoardMediaItem[]>()
  store.dispatch({ command: 'board.item.add', params: { items: [{ id: 'portrait', kind: 'workflow', name: 'Portrait',
    source: { kind: 'library', recordId: 'portrait' }, values: { prompt: 'Window light, dusk', steps: 30, seed: 104 },
    rect: { x: 24, y: 24, width: 340, height: 188 },
  }] } })
  for (const [index, prompt] of ['Window light, quiet studio', 'Window light, afternoon', 'Window light, dusk'].entries()) {
    store.dispatch({ command: 'board.run.add', params: { job: `portrait-${index}`, card: 'portrait',
      values: { prompt, steps: index === 0 ? 20 : 30, seed: 101 + index },
      names: { prompt: 'Prompt', steps: 'Steps', seed: 'Seed' },
      items: [{ id: `take-${index}`, kind: 'picture',
        asset: { digest: `blake3:${String(index + 1).repeat(64)}`, name: 'Portrait.jpg', mediaType: 'image/jpeg' },
        rect: { x: 388, y: 24 + index * 199, width: 280, height: 175 },
      }],
    } })
  }
  return <ProductSection title="Takes">
    <p class="dinkster-metadata">Component preview with stored values, not engine acceptance evidence. Shift-click a second picture to compare.</p>
    <ProductBoard store={store} assetUrl={() => '/templates/diner.jpg'} viewControls={() => null} onCompare={setCompare}
      card={(card, remove) => <ProductBoardCard name={card().name} kind={card().kind} lastRun="Completed"
        onRun={() => undefined} disabled onStop={() => undefined} onRemove={remove}>
        <p>{String(card().values['prompt'])}</p><p>Steps: {String(card().values['steps'])}</p><p>Seed: {String(card().values['seed'])}</p>
      </ProductBoardCard>}
      result={(item, _select, remove, actionsRef) => {
        const take = () => Object.values(document().runs ?? {}).find((run) => run.items.includes(item().id))!
        const differences = () => Object.entries(take().values!).flatMap(([key, value]) =>
          jsonSameValue(value, (document().items['portrait'] as BoardCardItem).values[key]) ? []
            : [{ name: take().names![key]!, value: String(value) }])
        return <ProductBoardResultBar differences={differences()} actionsRef={actionsRef} onRemove={remove}
          onUseValues={differences().length ? () => store.dispatch({ command: 'board.card.inputs',
            params: { id: 'portrait', values: take().values! } }) : undefined}
          continuation={{ kind: 'picture', recent: [], onChooseWorkflow: () => undefined, onChooseBlueprint: () => undefined }} />
      }} />
    <Show when={compare()}>{(items) => <ExecutedImageViewer images={items().map((item) => ({
      key: item.id, runtimeId: 'portrait', outputId: 'image', descriptorIndex: 0, kind: 'asset',
      url: '/templates/diner.jpg', mediaType: 'image/jpeg', name: item.asset.name,
    }))} initialIndex={0} initialMode="side-by-side"
      provenance={{ backendId: 'gallery', backendLabel: 'Gallery', backendAvailable: true, showBackend: false,
        workflowName: 'Portrait', nodeTitle: () => 'Portrait' }} onRequestClose={() => setCompare(undefined)} />}</Show>
  </ProductSection>
}
