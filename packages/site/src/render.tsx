import { render as renderDom, renderToString as renderHtml } from 'solid-js/web'
import { ProductStringsProvider } from '@dinkster/ui'
import type { JSX } from 'solid-js'
import strings from 'virtual:product-strings'

const withStrings = (view: () => JSX.Element) => (
  <ProductStringsProvider strings={strings}>{view()}</ProductStringsProvider>
)

export const render: typeof renderDom = (view, ...args) =>
  renderDom(() => withStrings(view), ...args)
export const renderToString = (
  view: () => JSX.Element,
  options?: Parameters<typeof renderHtml>[1],
) => renderHtml(() => withStrings(view), options)
