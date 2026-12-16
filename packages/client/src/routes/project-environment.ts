import {
  callRoute,
  type RouteMethods,
  type RouteTransport,
} from '../http-endpoint.js'

/** The engine's active environment; Home has no active engine environment. */
export class ProjectEnvironmentRoutes
  implements RouteMethods<'projectEnvironment'>
{
  constructor(private readonly transport: RouteTransport) {}

  active(signal?: AbortSignal): Promise<Response> {
    return callRoute(this.transport, 'projectEnvironment', 'active', {
      cache: 'no-store',
      ...(signal === undefined ? {} : { signal }),
    })
  }
}
