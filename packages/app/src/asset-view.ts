import type { DinksterConnection } from '@dinkster/client'
import { assetView, type AssetView } from './asset-content.js'
import { useSignal } from './solid-adapter.js'

export { assetView, type AssetView }

/** Called inside a Solid computation. A denial invalidates only this digest. */
export function useAsset(connection: DinksterConnection, digest: string): AssetView | undefined {
  if (!digest) return
  useSignal(connection.principalGeneration)()
  if (!useSignal(connection.assetAuthority.observe(digest))()) return
  return assetView(connection, digest)
}
