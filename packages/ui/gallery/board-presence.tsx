import { BoardStore, emptyBoard } from '@dinkster/core'
import { createSignal } from 'solid-js'
import { ProductBoard, ProductBoardCard, ProductBoardPresence, ProductButton, ProductSection } from '../src/index.js'

export function BoardPresenceGallery() {
  const store = new BoardStore(emptyBoard())
  store.dispatch({ command: 'board.item.add', params: { items: [{
    id: 'workflow', kind: 'workflow', name: 'Diner establishing shot', source: { kind: 'library', recordId: 'diner' },
    values: {}, rect: { x: 0, y: 104, width: 300, height: 188 },
  }] } })
  const [count, setCount] = createSignal(1)
  const [allowed, setAllowed] = createSignal(true)
  const [activity, setActivity] = createSignal('No jump requested')
  const people = () => [{ id: 'sam', name: 'Sam' }, { id: 'ana', name: 'Ana' }, { id: 'lee', name: 'Lee' }].slice(0, count())
  const summary = () => count() === 1 ? 'Sam is inside' : count() === 2 ? 'Sam and Ana are inside' : 'Sam and 2 others are inside'
  return <ProductSection title="Workflow presence">
    <p class="dinkster-metadata">Component preview with sample people. Follow reports a selection here; this is not a shared application session.</p>
    <div class="dinkster-actions">
    <ProductButton onClick={() => setCount(1)}>One person</ProductButton>
    <ProductButton onClick={() => setCount(2)}>Two people</ProductButton>
    <ProductButton onClick={() => setCount(3)}>Three people</ProductButton>
    <ProductButton onClick={() => setCount(0)}>No people</ProductButton>
    <ProductButton onClick={() => setAllowed((value) => !value)}>{allowed() ? 'Show without permission' : 'Allow opening'}</ProductButton>
    </div>
    <p class="dinkster-metadata" role="status">{activity()}</p>
    <ProductBoard store={store} assetUrl={() => ''} viewControls={() => null}
      card={(card, remove) => <>
        <ProductBoardPresence people={people()} summary={summary()} followLabel="Follow"
          onFollow={allowed() ? (id) => setActivity(`Jump requested for ${people().find((person) => person.id === id)?.name}`) : undefined} />
        <ProductBoardCard name={card().name} kind={card().kind} lastRun="Not run" disabled
          onRun={() => undefined} onStop={() => undefined} onRemove={remove}>
          <p class="dinkster-metadata">No exposed controls</p>
        </ProductBoardCard>
      </>} />
  </ProductSection>
}
