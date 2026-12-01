import { BoardStore, emptyBoard } from '@dinkster/core'
import { createMemo, createSignal } from 'solid-js'
import {
  ProductBoard,
  ProductBoardCard,
  ProductButton,
  ProductSection,
} from '../src/index.js'

export function BoardLinesGallery() {
  const [large, setLarge] = createSignal(false)
  const store = createMemo(() => {
    const board = new BoardStore(emptyBoard())
    const count = large() ? 100 : 2
    if (!large()) {
      board.dispatch({
        command: 'board.item.add',
        params: {
          items: [
            {
              id: 'section',
              kind: 'section',
              name: 'Diner sequence',
              rect: { x: 0, y: -80, width: 970, height: 550 },
            },
            {
              id: 'nested-section',
              kind: 'section',
              name: 'Enhance',
              sectionId: 'section',
              rect: { x: 480, y: -30, width: 470, height: 480 },
            },
          ],
        },
      })
    }
    for (let index = 0; index < count; index++) {
      const inputKey = 'picture'
      const asset = {
        digest: `blake3:${'a'.repeat(64)}`,
        name: 'Diner.jpg',
        mediaType: 'image/jpeg',
      }
      const x = (index % 10) * (large() ? 700 : 480) + 24
      const y = Math.floor(index / 10) * 600 + 24
      board.dispatch({
        command: 'board.item.add',
        params: {
          items: [
            {
              id: `card-${index}`,
              kind: 'workflow',
              ...(!large() ? { sectionId: index === 0 ? 'section' : 'nested-section' } : {}),
              name: index === 0 ? 'Diner at night' : 'Enhance details',
              source: { kind: 'library', recordId: 'diner' },
              values: index === 1 ? { [inputKey]: asset } : {},
              ...(index === 1
                ? { continuedFrom: [{ itemId: 'result-0-0', inputKey }] }
                : {}),
              rect: { x, y, width: large() ? 260 : 230, height: 188 },
            },
          ],
        },
      })
      board.dispatch({
        command: 'board.run.add',
        params: {
          job: `run-${index}`,
          card: `card-${index}`,
          items: Array.from({ length: 3 }, (_, result) => ({
            id: `result-${index}-${result}`,
            kind: 'picture' as const,
            asset,
            rect: large()
              ? {
                  x: x + 310,
                  y: y + 120 + result * 130,
                  width: 180,
                  height: 112,
                }
              : {
                  x: x + 270,
                  y: y + 120 + result * 110,
                  width: 140,
                  height: 88,
                },
          })),
        },
      })
    }
    return board
  })
  return (
    <ProductSection title="Board lines">
      <p class="dinkster-metadata">
        Saved result and Continue with links. Select a card or picture to trace
        its sources and uses. No engine is connected.
      </p>
      <ProductButton onClick={() => setLarge((value) => !value)}>
        {large() ? 'Show two cards' : 'Show 400 items'}
      </ProductButton>
      <ProductBoard
        store={store()}
        assetUrl={() => '/templates/diner.jpg'}
        viewControls={() => null}
        card={(card, remove, inputPosition) => (
          <ProductBoardCard
            name={card().name}
            kind={card().kind}
            lastRun="Completed"
            onRun={() => undefined}
            onStop={() => undefined}
            onRemove={remove}
            onInputPosition={(key, offset) =>
              inputPosition(key, offset, () => card().values[key])
            }
          >
            <p
              class="dinkster-metadata"
              data-board-input-key={card().continuedFrom?.[0]?.inputKey}
            >
              {card().continuedFrom
                ? 'Picture: Diner.jpg'
                : 'A rainy diner at night'}
            </p>
          </ProductBoardCard>
        )}
      />
    </ProductSection>
  )
}
