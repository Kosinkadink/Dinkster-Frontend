import { DinksterConnection } from '@dinkster/client'
import { asConnectionId } from '@dinkster/core'

/** Real grant lifetimes for media tests whose byte readers are in-memory. */
export function assetAccess(): Pick<DinksterConnection, 'api' | 'assetAuthority' | 'principalGeneration' | 'assetUrl'> {
  const connection = new DinksterConnection({ id: asConnectionId('media'), baseUrl: 'http://media.test', clientId: 'media' })
  return {
    api: connection.api,
    assetAuthority: connection.assetAuthority,
    principalGeneration: connection.principalGeneration,
    assetUrl: (digest: string) => connection.assetUrl(digest),
  }
}
