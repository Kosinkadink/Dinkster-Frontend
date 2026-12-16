import { render } from '../render.js'
import { ProductMenu } from '../../src/menu.js'
import { ProductSelect } from '../../src/select.js'
import { ProductTextInput } from '../../src/controls.js'

export function mount(kind: 'menu' | 'select', count: number, detailed: boolean) {
  const host = document.createElement('div')
  document.body.replaceChildren(host)
  const options = Array.from({ length: count }, (_, index) => ({
    value: String(index), label: `Choice ${index + 1}`,
    ...(detailed ? { detail: 'More about this choice', description: 'More about this choice' } : {}),
  }))
  render(() => <section class="dinkster-root" role="region" aria-label="Dropdown fixture">
    <ProductTextInput type="search" aria-label="Panel search" placeholder="Panel search" />
    <div data-testid="dropdown-trigger">
      {kind === 'menu'
        ? <ProductMenu label="Choices" filter={{ label: 'Filter choices' }} items={options.map(option => ({ ...option, onSelect: () => undefined }))} />
        : <ProductSelect aria-label="Choices" options={options} />}
    </div>
  </section>, host)
}
