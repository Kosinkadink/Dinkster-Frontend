import {
  callRoute,
  type RouteMethods,
  type RouteTransport,
} from '../http-endpoint.js'

export class AssetGuessRoutes implements RouteMethods<'assetGuess'> {
  constructor(private readonly transport: RouteTransport) {}

  guess(body: {
    readonly names: readonly string[]
    readonly project: string
    readonly digestHints?: Readonly<Record<string, string>>
  }): Promise<Response> {
    return callRoute(this.transport, 'assetGuess', 'guess', {
      body,
      expectedStatuses: [400],
    })
  }
}
