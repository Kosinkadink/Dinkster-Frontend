import type { DinksterConnection } from '@dinkster/client'
import { dataRead } from './data-invalidation.js'

export function secretNamesRead(connection: Pick<DinksterConnection, 'fetchSecretNames' | 'principalGeneration' | 'secretRevision'>) {
  return dataRead(connection, 'secret-names', [connection.principalGeneration.get(), connection.secretRevision.get()],
    () => connection.fetchSecretNames())
}
