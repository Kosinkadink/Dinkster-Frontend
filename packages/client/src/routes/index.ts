import type { RouteArea, RouteMethods, RouteTransport } from '../http-endpoint.js'
import { MemoryRoutes } from './memory.js'

export { MemoryRoutes }

/** One client per area of the engine's frontend-audience routes. */
export interface EngineApi {
  readonly memory: MemoryRoutes
}

export function engineApi(
  transport: RouteTransport,
  principal: () => AbortSignal,
): EngineApi {
  return {
    memory: new MemoryRoutes(transport, principal),
  } satisfies { readonly [A in RouteArea]: RouteMethods<A> }
}
