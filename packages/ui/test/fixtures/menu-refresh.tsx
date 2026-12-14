import { createSignal } from 'solid-js'
import { render } from 'solid-js/web'
import { ProductMenu } from '../../src/menu.js'

export function mount() {
  const [availability, setAvailability] = createSignal('Catalog loading')
  const container = document.createElement('div')
  container.className = 'dinkster-root'
  document.body.replaceChildren(container)
  render(() => <ProductMenu label="Choose a source"
    filter={{ label: 'Filter sources', placeholder: 'Find a source' }}
    items={['Image', 'Audio', 'Video', ...Array.from({ length: 40 }, (_, index) => `Source ${index + 1}`)].map((label) => ({
      label,
      accessibleDescription: availability(),
      onSelect: () => {},
    }))} />, container)
  return { refresh: () => setAvailability((current) => current === 'Catalog ready' ? 'Catalog updated' : 'Catalog ready') }
}
