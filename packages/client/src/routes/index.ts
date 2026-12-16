import type { RouteArea, RouteMethods, RouteTransport } from '../http-endpoint.js'
import { MemoryRoutes } from './memory.js'
import { RuntimeSettingsRoutes } from './runtime-settings.js'

export { MemoryRoutes, RuntimeSettingsRoutes }

/** One client per area of the engine's frontend-audience routes. */
export interface EngineApi {
  readonly memory: MemoryRoutes
  readonly runtimeSettings: RuntimeSettingsRoutes
}

export function engineApi(
  transport: RouteTransport,
  principal: () => AbortSignal,
): EngineApi {
  return {
    memory: new MemoryRoutes(transport, principal),
    runtimeSettings: new RuntimeSettingsRoutes(transport),
  } satisfies { readonly [A in RouteArea]: RouteMethods<A> }
}
