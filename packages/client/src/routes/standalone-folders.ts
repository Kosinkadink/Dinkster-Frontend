import {
  callRoute,
  type RouteMethods,
  type RouteTransport,
} from '../http-endpoint.js'

/** A standalone engine can explain why Home folder browsing is unavailable. */
export class StandaloneFoldersRoutes
  implements RouteMethods<'standaloneFolders'>
{
  constructor(private readonly transport: RouteTransport) {}

  places(signal?: AbortSignal): Promise<Response> {
    return callRoute(this.transport, 'standaloneFolders', 'places', {
      cache: 'no-store',
      ...(signal === undefined ? {} : { signal }),
    })
  }
}
