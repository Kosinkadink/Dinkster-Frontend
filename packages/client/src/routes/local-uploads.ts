import {
  callRoute,
  type RouteMethods,
  type RouteTransport,
} from '../http-endpoint.js'

interface ProofRequest {
  readonly headers: Readonly<Record<string, string>>
  readonly signal: AbortSignal
}

export class LocalUploadsRoutes implements RouteMethods<'localUploads'> {
  constructor(private readonly transport: RouteTransport) {}

  challenge(origin: string, options: ProofRequest): Promise<Response> {
    return callRoute(this.transport, 'localUploads', 'challenge', {
      body: { origin },
      ...options,
      expectedStatuses: [400, 403],
      ignoreFailure: true,
    })
  }

  redeem(
    challenge: string,
    proof: string,
    options: ProofRequest,
  ): Promise<Response> {
    return callRoute(this.transport, 'localUploads', 'redeem', {
      body: { challenge, proof },
      ...options,
      ignoreFailure: true,
    })
  }
}
