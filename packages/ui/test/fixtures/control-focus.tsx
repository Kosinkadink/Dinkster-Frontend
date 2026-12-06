import { render } from 'solid-js/web'
import { ProductTabs } from '../../../app/src/ProductTabs.js'
import { ProductPanel, ProductSection } from '../../src/layout.js'
import { CanvasCurvePlot } from '../../src/canvas-editor.js'

export function mount() {
  const container = document.createElement('div')
  document.body.replaceChildren(container)
  return render(
    () => (
      <ProductPanel>
        <ProductSection title="Keyboard focus">
          <ProductTabs
            ariaLabel="Sections"
            tabs={[
              { id: 'one', label: 'One', panel: 'First section' },
              { id: 'two', label: 'Two', panel: 'Second section' },
            ]}
          />
          <CanvasCurvePlot
            label="Curve"
            points={[{ position: 0, value: 0 }, { position: 1, value: 1 }]}
            sample={(position) => position}
            onSelect={() => {}}
          />
        </ProductSection>
      </ProductPanel>
    ),
    container,
  )
}
