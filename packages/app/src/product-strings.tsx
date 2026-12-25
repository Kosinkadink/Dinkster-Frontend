import { ProductStringsProvider, type ProductStrings } from '@dinkster/ui'
import type { JSX } from 'solid-js'
import { useAppMessageGroup } from './locale.js'

export function AppProductStringsProvider(props: { children: JSX.Element }) {
  const strings: () => ProductStrings = useAppMessageGroup('product')
  return (
    <ProductStringsProvider strings={strings()}>
      {props.children}
    </ProductStringsProvider>
  )
}
