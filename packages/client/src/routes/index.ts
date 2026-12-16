import type {
  RouteArea,
  RouteMethods,
  RouteTransport,
} from '../http-endpoint.js'
import { MemoryRoutes } from './memory.js'
import { RuntimeSettingsRoutes } from './runtime-settings.js'
import { IdentityRoutes } from './identity.js'
import { ExecutionRoutes } from './execution.js'
import { CollabRoutes } from './collab.js'
import type { AccountStatus } from '../dinkster-wire.js'

export { MemoryRoutes, RuntimeSettingsRoutes, IdentityRoutes, ExecutionRoutes, CollabRoutes }

/** One client per area of the engine's frontend-audience routes. */
export interface EngineApi {
  readonly collab: CollabRoutes
  readonly execution: ExecutionRoutes
  readonly identity: IdentityRoutes
  readonly memory: MemoryRoutes
  readonly runtimeSettings: RuntimeSettingsRoutes
}

export function engineApi(
  transport: RouteTransport,
  principal: () => AbortSignal,
  onAccountStatus: (status: AccountStatus) => void,
  onSecretChanged: () => void,
): EngineApi {
  return {
    collab: new CollabRoutes(transport),
    execution: new ExecutionRoutes(transport),
    identity: new IdentityRoutes(transport, onAccountStatus, onSecretChanged),
    memory: new MemoryRoutes(transport, principal),
    runtimeSettings: new RuntimeSettingsRoutes(transport),
  } satisfies { readonly [A in RouteArea]: RouteMethods<A> }
}
