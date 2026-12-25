import type { DinksterConnection } from '@dinkster/client'
import { useAsset, type AssetView } from './asset-view.js'
import type { ExecutedImage } from './executed-image-inventory.js'

/** Bind saved results to the same access lifetime as every other asset display. */
export function runAssetImages(images: readonly ExecutedImage[], connection: DinksterConnection | undefined): readonly ExecutedImage[] {
  return images.flatMap((image) => {
    if (!image.digest) return [image]
    const asset = connection && useAsset(connection, image.digest)
    return asset ? [{ ...image, key: `${image.key}:${asset.key}`, url: asset.url, asset }] : []
  })
}

export function assetThumbnail(asset: AssetView, mediaType: string): ExecutedImage {
  return { key: asset.key, url: asset.url, asset, runtimeId: '', outputId: '', descriptorIndex: 0, kind: 'asset', mediaType }
}
