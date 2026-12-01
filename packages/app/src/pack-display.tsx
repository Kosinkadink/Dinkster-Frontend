import type { JSX } from 'solid-js'
import { ProductBrandMark, ProductDisclosure } from '@dinkster/ui'
import { useAppMessage } from './locale.js'

export const isDinksterPack = (id: string): boolean => id.startsWith('dinkster-')

export const packDisplayName = (id: string, name = id): string =>
  isDinksterPack(id) ? name.replace(/^dinkster[- ]/i, '').replace(/-/g, ' ').toLowerCase() : name

export function DinksterPackGroup(props: { readonly count: number; readonly open: boolean; readonly onToggle?: (open: boolean) => void; readonly children: JSX.Element }) {
  const message = useAppMessage()
  return <ProductDisclosure surface="dinkster-packs" title={<><ProductBrandMark /><span>{message('shell.applicationTitle')}</span><span class="dinkster-metadata">{props.count}</span></>}
    open={props.open} onClick={(event) => {
      if (!props.onToggle || !(event.target as Element).closest('summary')) return
      event.preventDefault()
      props.onToggle(!props.open)
    }}>{props.children}</ProductDisclosure>
}
