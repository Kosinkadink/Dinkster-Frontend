import type { JSX } from 'solid-js'
import type { CollectionEntry } from '@dinkster/core'
import { ProductImage } from '@dinkster/ui'

/** The same cancellable thumbnail lifetime serves cards and selection details. */
export function CollectionImage(props: {
  readonly entry: Pick<CollectionEntry, 'thumbUrl' | 'thumbRender' | 'thumbKey'>
  readonly class: 'collection-thumb' | 'asset-preview'
  readonly alt: string
  readonly fallback: JSX.Element
  readonly loading?: 'lazy' | 'eager'
  readonly onError?: () => void
  readonly onLoad?: JSX.EventHandler<HTMLImageElement, Event>
}) {
  return <ProductImage place={props.class === 'asset-preview' ? 'preview' : 'collection'}
    src={props.entry.thumbUrl} render={props.entry.thumbRender} sourceKey={props.entry.thumbKey}
    alt={props.alt} fallback={props.fallback ?? null} loading={props.loading ?? 'lazy'} draggable
    onError={props.onError} {...(props.onLoad === undefined ? {} : { onLoad: props.onLoad })} />
}
