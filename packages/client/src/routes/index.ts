import type {
  RouteArea,
  RouteMethods,
  RouteTransport,
} from '../http-endpoint.js'
import { MemoryRoutes } from './memory.js'
import { RuntimeSettingsRoutes } from './runtime-settings.js'
import { IdentityRoutes } from './identity.js'
import { ExecutionRoutes } from './execution.js'
import { ModelsRoutes, type ModelsContext } from './models.js'
import type { AccountStatus } from '../dinkster-wire.js'

export {
  MemoryRoutes,
  RuntimeSettingsRoutes,
  IdentityRoutes,
  ExecutionRoutes,
  ModelsRoutes,
}

/** One client per area of the engine's frontend-audience routes. */
export interface EngineApi {
  readonly execution: ExecutionRoutes
  readonly identity: IdentityRoutes
  readonly memory: MemoryRoutes
  readonly models: ModelsRoutes
  readonly runtimeSettings: RuntimeSettingsRoutes
}

export function engineApi(
  transport: RouteTransport,
  principal: () => AbortSignal,
  onAccountStatus: (status: AccountStatus) => void,
  onSecretChanged: () => void,
  models: () => ModelsContext,
): EngineApi {
  return {
    execution: new ExecutionRoutes(transport),
    identity: new IdentityRoutes(transport, onAccountStatus, onSecretChanged),
    memory: new MemoryRoutes(transport, principal),
    models: new ModelsRoutes(models),
    runtimeSettings: new RuntimeSettingsRoutes(transport),
  } satisfies { readonly [A in RouteArea]: RouteMethods<A> }
}
