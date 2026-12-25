import type { AssetView } from '../asset-view.js'
import { isModel3dMime } from '../model3d-mime.js'
import { createEffect, createMemo, createSignal, onCleanup, type JSX } from 'solid-js'
import type { CollectionEntry } from '@dinkster/core'
import { ProductImage } from '@dinkster/ui'
import { assetItemOf } from './collection-adapter.js'

/** Full image or 3D poster, bound to the same authority as tile renditions. */
export function AssetImage(props: {
  readonly entry: CollectionEntry
  readonly assetAccess: (digest: string) => AssetView | undefined
  readonly place: 'collection' | 'preview'
  readonly alt: string
  readonly fallback: JSX.Element
  readonly loading?: 'lazy' | 'eager'
  readonly onError?: () => void
  readonly onLoad?: JSX.EventHandler<HTMLImageElement, Event>
}) {
  const source = createMemo(() => {
    const item = assetItemOf(props.entry)
    const asset = props.assetAccess(item?.digest ?? '')
    return asset === undefined ? undefined : { asset, mediaType: item?.mediaType ?? '' }
  }, undefined, { equals: (before, after) => before?.asset.key === after?.asset.key })
  const [revoked, setRevoked] = createSignal(false)
  createEffect(() => {
    const asset = source()?.asset
    setRevoked(asset?.signal.aborted ?? false)
    if (asset === undefined) return
    const revoke = () => setRevoked(true)
    asset.signal.addEventListener('abort', revoke, { once: true })
    onCleanup(() => asset.signal.removeEventListener('abort', revoke))
  })
  return <ProductImage src={undefined} place={props.place} sourceKey={revoked() ? undefined : source()?.asset.key}
    render={source() === undefined || revoked() ? undefined : (signal) => renderAssetPicture(source()!.asset, source()!.mediaType, signal)}
    alt={props.alt} fallback={props.fallback} loading={props.loading ?? 'lazy'} draggable
    onError={props.onError} {...(props.onLoad === undefined ? {} : { onLoad: props.onLoad })} />
}

/** Rendering owns its object URLs; access owns authorization and byte lifetime. */
export async function renderAssetPicture(asset: AssetView, mediaType: string, signal?: AbortSignal): Promise<string> {
  const request = AbortSignal.any([asset.signal, ...(signal ? [signal] : [])])
  const blob = await asset.blob(request, mediaType === 'image/gif' ? 'thumbnail' : 'bytes')
  request.throwIfAborted()
  if (blob === undefined || !asset.current()) throw new Error('Asset preview changed during load')
  const url = URL.createObjectURL(blob)
  if (!isModel3dMime(mediaType)) {
    request.addEventListener('abort', () => URL.revokeObjectURL(url), { once: true })
    return url
  }
  try {
    const viewer = await import('../model3d-viewer.js')
    request.throwIfAborted()
    const poster = await viewer.renderModel3dPosterUrl(url, mediaType)
    if (request.aborted || !asset.current()) { URL.revokeObjectURL(poster); throw new Error('Asset preview changed during load') }
    request.addEventListener('abort', () => URL.revokeObjectURL(poster), { once: true })
    return poster
  } finally { URL.revokeObjectURL(url) }
}
