import type { DinksterConnection } from '@dinkster/client'
import { dataRead } from './data-invalidation.js'

export function secretNamesRead(connection: Pick<DinksterConnection, 'principalGeneration' | 'secretRevision'> & { readonly api: { readonly identity: Pick<DinksterConnection['api']['identity'], 'secretNames'> } }) {
  return dataRead(connection, 'secret-names', [connection.principalGeneration.get(), connection.secretRevision.get()],
    () => connection.api.identity.secretNames())
}
