import {
  callRoute,
  type LocalUploadTransport,
  type RouteMethods,
} from '../http-endpoint.js'

export class LocalUploadProofRoutes
  implements RouteMethods<'localUploadProof'>
{
  constructor(private readonly transport: LocalUploadTransport) {}

  prove(challenge: string, signal?: AbortSignal): Promise<Response> {
    return callRoute(this.transport, 'localUploadProof', 'prove', {
      body: { challenge },
      ignoreFailure: true,
      ...(signal === undefined ? {} : { signal }),
    })
  }

  preflight(signal?: AbortSignal): Promise<Response> {
    return callRoute(this.transport, 'localUploadProof', 'preflight', {
      ...(signal === undefined ? {} : { signal }),
    })
  }
}
