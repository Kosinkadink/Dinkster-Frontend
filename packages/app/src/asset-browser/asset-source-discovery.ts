import { createEffect, onCleanup, untrack } from 'solid-js'
import type { DinksterConnection, MountDescriptor } from '@dinkster/client'
import { createPageLoad, retainedPageRead } from '@dinkster/ui'
import { useSignal } from '../solid-adapter.js'
import { mountAssetSources } from './mountAssetSource.js'
import type { AssetSourceAdapter } from './types.js'

/** Publish the mounts and their kind probes as one complete answer. */
export function createAssetSourceDiscovery(
  connection: () => DinksterConnection,
  kind: () => string | undefined,
  enabled: () => boolean = () => true,
) {
  const page = createPageLoad<{ mounts: readonly MountDescriptor[]; sources: readonly AssetSourceAdapter[] }>()
  const load = async () => {
    if (!enabled()) return
    const owner = connection()
    const wanted = kind()
    return page.load(retainedPageRead(owner, JSON.stringify(['asset-sources', owner.principalGeneration.get(), wanted]), async () => {
      const mounts = await owner.listMounts()
      return { mounts, sources: await mountAssetSources(owner, wanted, mounts) }
    }))
  }
  createEffect(() => {
    if (!enabled()) return
    const owner = connection()
    useSignal(owner.principalGeneration)()
    kind()
    onCleanup(owner.onMountsChanged(() => { void load() }))
    untrack(() => { void load() })
  })
  return { page, load, sources: () => page.value()?.sources, mounts: () => page.value()?.mounts ?? [] }
}
