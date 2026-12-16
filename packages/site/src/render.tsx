import { render as renderDom, renderToString as renderHtml } from 'solid-js/web'
import { ProductStringsProvider, type ProductStrings } from '@dinkster/ui'
import type { JSX } from 'solid-js'
import english from '../../app/src/locales/en.json'

// Site pages currently use English; share the app catalog rather than UI defaults.
const strings = new Proxy({} as ProductStrings, {
  get: (_target, key) => english[`product.${key as keyof ProductStrings}`],
})

const withStrings = (view: () => JSX.Element) => (
  <ProductStringsProvider strings={strings}>{view()}</ProductStringsProvider>
)

export const render: typeof renderDom = (view, ...args) =>
  renderDom(() => withStrings(view), ...args)
export const renderToString = (
  view: () => JSX.Element,
  options?: Parameters<typeof renderHtml>[1],
) => renderHtml(() => withStrings(view), options)
