import type { DinksterConnection } from '@dinkster/client'
import { sharedPageRead } from '@dinkster/ui'

type Entity = 'fetchRuntimeSettings' | 'fetchModelSettings' | 'fetchLibraryStorage' |
  'fetchModelProvider' | 'fetchPrincipals' | 'fetchDelegations'

/** A connection owns its project; principal changes and writes discard its prior authority. */
export function engineRead<K extends Entity>(
  connection: Pick<DinksterConnection, K> & Partial<Pick<DinksterConnection, 'principalGeneration'>>,
  method: K,
) {
  return sharedPageRead<Awaited<ReturnType<DinksterConnection[K]>>>(connection,
    JSON.stringify(['engine-entity', method, connection.principalGeneration?.get() ?? 0]),
    () => connection[method]() as Promise<Awaited<ReturnType<DinksterConnection[K]>>>)
}
