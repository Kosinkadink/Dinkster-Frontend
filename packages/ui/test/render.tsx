import { render as renderDom } from 'solid-js/web'
import { ProductStringsProvider } from '../src/strings.js'
import { testProductStrings } from './product-strings.js'

export const render: typeof renderDom = (view, ...args) =>
  renderDom(
    () => (
      <ProductStringsProvider strings={testProductStrings}>
        {view()}
      </ProductStringsProvider>
    ),
    ...args,
  )
