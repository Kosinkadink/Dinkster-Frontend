import { For } from 'solid-js'
import { ProductScrollbar, ProductSection } from '../src/index.js'

const rows = Array.from({ length: 40 }, (_, index) => `Row ${index + 1}`)
const columns = Array.from({ length: 12 }, (_, index) => `Column ${index + 1}`)

export function ScrollbarsGallery() {
  let list!: HTMLUListElement
  let strip!: HTMLDivElement
  let table!: HTMLDivElement
  let outer!: HTMLDivElement
  let inner!: HTMLUListElement
  return <ProductSection title="Scrollbars">
    <p class="dinkster-description">Every scrolling surface draws the same bar: no track, 8 px wide with a 6 px fully rounded thumb, brighter under the pointer and while dragged. Drag the thumb, press the empty bar to page, or scroll with the wheel, touch or keyboard.</p>
    <div class="dinkster-scrollbar-examples">
      <section class="dinkster-scrollbar-example" aria-label="Vertical list">
        <h3 class="dinkster-scrollbar-example-title">Vertical list</h3>
        <ul ref={list} class="dinkster-scrollbar-example-list" data-example="vertical" tabindex="0">
          <For each={rows}>{(row) => <li class="dinkster-scrollbar-example-row">{row}</li>}</For>
        </ul>
        <ProductScrollbar target={() => list} />
      </section>
      <section class="dinkster-scrollbar-example" aria-label="Horizontal strip">
        <h3 class="dinkster-scrollbar-example-title">Horizontal strip</h3>
        <div ref={strip} class="dinkster-scrollbar-example-strip" data-example="horizontal" tabindex="0">
          <For each={columns}>{(column) => <span class="dinkster-scrollbar-example-cell">{column}</span>}</For>
        </div>
        <ProductScrollbar target={() => strip} />
      </section>
      <section class="dinkster-scrollbar-example" aria-label="Both directions">
        <h3 class="dinkster-scrollbar-example-title">Both directions</h3>
        <div class="dinkster-scrollbar-example-table dinkster-scroll-frame">
          <div ref={table} class="dinkster-scroll-viewport" data-example="both" tabindex="0">
            <For each={rows}>{(row) => <div class="dinkster-scrollbar-example-strip-row">
              <For each={columns}>{(column) => <span class="dinkster-scrollbar-example-cell">{row}, {column}</span>}</For>
            </div>}</For>
          </div>
          <ProductScrollbar target={() => table} outside />
        </div>
      </section>
      <section class="dinkster-scrollbar-example" aria-label="List inside a scrolling panel">
        <h3 class="dinkster-scrollbar-example-title">List inside a scrolling panel</h3>
        <div ref={outer} class="dinkster-scrollbar-example-panel" data-example="nested" tabindex="0">
          <p class="dinkster-description">The panel scrolls, and so does the list inside it. Each keeps its own bar, and the list's bar stays inside the panel.</p>
          <ul ref={inner} class="dinkster-scrollbar-example-list" data-example="nested-list" tabindex="0">
            <For each={rows}>{(row) => <li class="dinkster-scrollbar-example-row">{row}</li>}</For>
          </ul>
          <ProductScrollbar target={() => inner} />
          <p class="dinkster-description">More panel text below the list keeps the panel scrolling.</p>
          <p class="dinkster-description">Scroll the panel to move the list and its bar together.</p>
        </div>
        <ProductScrollbar target={() => outer} />
      </section>
    </div>
  </ProductSection>
}
