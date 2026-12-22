import type { DinksterConnection } from '@dinkster/client'
import { createSignal, onCleanup } from 'solid-js'
import { isAssetRefValue } from '@dinkster/core'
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

export function captureValue<T>(connection: DinksterConnection | undefined, value: T, stop?: () => void) {
  if (!connection || !isAssetRefValue(value)) return value
  const view = useAsset(connection, value.digest)
  if (!view) stop?.()
  else if (stop) {
    view.signal.addEventListener('abort', stop, { once: true })
    onCleanup(() => view.signal.removeEventListener('abort', stop))
  }
  return view ? value : undefined
}

/** A run may reveal additional model resources only after its manifest arrives. */
export function createModelIdentity() {
  const [revision, change] = createSignal(0)
  let subscriptions: (() => void)[] = []
  const reset = () => subscriptions.splice(0).forEach(remove => remove())
  onCleanup(reset)
  return {
    key(connection: DinksterConnection | undefined, inputs: unknown) {
      return JSON.stringify([revision(), connection && useSignal(connection.principalGeneration)(), inputs],
        (_key, value: unknown) => isAssetRefValue(value) ? (connection && useAsset(connection, value.digest)?.key) ?? null : value)
    },
    observe() {
      reset()
      const current = subscriptions = [] as (() => void)[]
      return (connection: DinksterConnection, digest: string) => {
        if (current !== subscriptions) return
        current.push(connection.assetAuthority.observe(digest).subscribe(() => change(n => n + 1)))
      }
    },
  }
}
