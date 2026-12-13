import type { DinksterConnection } from '@dinkster/client'
import { retainedPageRead } from '@dinkster/ui'

export function secretNamesRead(connection: Pick<DinksterConnection, 'fetchSecretNames' | 'principalGeneration' | 'secretRevision'>) {
  return retainedPageRead(connection, JSON.stringify(['secret-names', connection.principalGeneration.get(), connection.secretRevision.get()]),
    () => connection.fetchSecretNames())
}
