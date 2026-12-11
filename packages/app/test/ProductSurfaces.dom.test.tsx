import { render } from 'solid-js/web'
import { expect, it } from 'vitest'
import { ProductEmptyState } from '../src/ProductSurfaces.js'

it('separates an empty-state title and hint without doubling existing punctuation', () => {
  const root = document.createElement('div')
  const dispose = render(() => <>
    <ProductEmptyState title="Not shared" hint="This workflow is local." />
    <ProductEmptyState title="No saved workflows." hint="Import a workflow to start." />
    <ProductEmptyState title="No runs for this workflow" />
  </>, root)
  try {
    expect([...root.querySelectorAll('[role="status"]')].map((element) => element.textContent)).toEqual([
      'Not shared. This workflow is local.',
      'No saved workflows. Import a workflow to start.',
      'No runs for this workflow',
    ])
  } finally { dispose() }
})
