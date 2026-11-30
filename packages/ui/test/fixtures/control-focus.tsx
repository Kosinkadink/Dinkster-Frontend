import { render } from 'solid-js/web'
import { ProductTabs } from '../../../app/src/ProductTabs.js'
import { ProductPanel, ProductSection } from '../../src/layout.js'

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
        </ProductSection>
      </ProductPanel>
    ),
    container,
  )
}
