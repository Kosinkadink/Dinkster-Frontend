import {
  callRoute,
  type RouteMethods,
  type SupervisorTransport,
} from '../http-endpoint.js'

type Options = {
  readonly signal?: AbortSignal | undefined
  /** Record a refusal's message in the Log, for a caller that shows its own text. */
  readonly logDetail?: true | undefined
}

const sent = (options: Options) => ({
  ...(options.signal === undefined ? {} : { signal: options.signal }),
  ...(options.logDetail ? { logDetail: true as const } : {}),
})

const read = (options: Options) => ({ cache: 'no-store' as const, ...sent(options) })

const json = async <T>(response: Promise<Response>): Promise<T> =>
  (await (await response).json()) as T

/**
 * Home's installation jobs. Each operation has a plan route that reviews it
 * and a start route that runs the reviewed plan by its id; Home runs one job
 * at a time. Refusals carry the envelope's code, and a start's refusal of a
 * plan also carries `refusal` and `refusals` in the failure's body.
 */
export class SetupRoutes implements RouteMethods<'setup'> {
  constructor(private readonly transport: SupervisorTransport) {}

  planSetup<T>(query: Readonly<Record<string, string>>, options: Options = {}): Promise<T> {
    return json(callRoute(this.transport, 'setup', 'planSetup', { query, ...read(options) }))
  }

  planUpdate<T>(root: string, channel?: 'stable' | 'nightly', options: Options & { selected?: readonly string[] } = {}): Promise<T> {
    const query = { root, ...(channel ? { channel } : {}), ...(options.selected ? { selected: options.selected } : {}) }
    return json(callRoute(this.transport, 'setup', 'planUpdate', { query, ...read(options) }))
  }

  planCheck<T>(root: string, options: Options = {}): Promise<T> {
    return json(callRoute(this.transport, 'setup', 'planCheck', { query: { root }, ...read(options) }))
  }

  planRepair<T>(root: string, options: Options = {}): Promise<T> {
    return json(callRoute(this.transport, 'setup', 'planRepair', { query: { root }, ...read(options) }))
  }

  planCleanup<T>(root: string, options: Options = {}): Promise<T> {
    return json(callRoute(this.transport, 'setup', 'planCleanup', { query: { root }, ...read(options) }))
  }

  planRestore<T>(root: string, entry: number, options: Options = {}): Promise<T> {
    return json(
      callRoute(this.transport, 'setup', 'planRestore', {
        query: { root, entry: String(entry) },
        ...read(options),
      }),
    )
  }

  planMove<T>(form: { readonly root: string; readonly destination: string }, options: Options = {}): Promise<T> {
    return json(callRoute(this.transport, 'setup', 'planMove', { body: form, ...sent(options) }))
  }

  planRemove<T>(root: string, options: Options = {}): Promise<T> {
    return json(callRoute(this.transport, 'setup', 'planRemove', { body: { root }, ...sent(options) }))
  }

  /** The development form is reviewed field by field; each refusal is part of the plan. */
  planDevelopment<T>(form: unknown, options: Options = {}): Promise<T> {
    return json(callRoute(this.transport, 'setup', 'planDevelopment', { body: form, ...sent(options) }))
  }

  startSetup<T>(planId: string, options: Options = {}): Promise<T> {
    return json(callRoute(this.transport, 'setup', 'startSetup', { body: { planId }, ...sent(options) }))
  }

  startUpdate<T>(planId: string, options: Options = {}): Promise<T> {
    return json(callRoute(this.transport, 'setup', 'startUpdate', { body: { planId }, ...sent(options) }))
  }

  startCheck<T>(planId: string, options: Options = {}): Promise<T> {
    return json(callRoute(this.transport, 'setup', 'startCheck', { body: { planId }, ...sent(options) }))
  }

  startRepair<T>(planId: string, options: Options = {}): Promise<T> {
    return json(callRoute(this.transport, 'setup', 'startRepair', { body: { planId }, ...sent(options) }))
  }

  startCleanup<T>(planId: string, options: Options = {}): Promise<T> {
    return json(callRoute(this.transport, 'setup', 'startCleanup', { body: { planId }, ...sent(options) }))
  }

  startRestore<T>(planId: string, options: Options = {}): Promise<T> {
    return json(callRoute(this.transport, 'setup', 'startRestore', { body: { planId }, ...sent(options) }))
  }

  startMove<T>(planId: string, options: Options = {}): Promise<T> {
    return json(callRoute(this.transport, 'setup', 'startMove', { body: { planId }, ...sent(options) }))
  }

  startRemove<T>(planId: string, options: Options = {}): Promise<T> {
    return json(callRoute(this.transport, 'setup', 'startRemove', { body: { planId }, ...sent(options) }))
  }

  startDevelopment<T>(planId: string, options: Options = {}): Promise<T> {
    return json(
      callRoute(this.transport, 'setup', 'startDevelopment', { body: { planId }, ...sent(options) }),
    )
  }

  /** The job Home is running or last ran, under `activeJob`. */
  activeJob<T>(options: Options = {}): Promise<T> {
    return json(callRoute(this.transport, 'setup', 'activeJob', read(options)))
  }

  setupJob<T>(id: string, options: Options = {}): Promise<T> {
    return json(callRoute(this.transport, 'setup', 'setupJob', { params: { id }, ...read(options) }))
  }

  cancelSetupJob<T>(id: string, options: Options = {}): Promise<T> {
    return json(callRoute(this.transport, 'setup', 'cancelSetupJob', { params: { id }, ...sent(options) }))
  }

  installationJob<T>(id: string, options: Options = {}): Promise<T> {
    return json(
      callRoute(this.transport, 'setup', 'installationJob', { params: { id }, ...read(options) }),
    )
  }

  cancelInstallationJob<T>(id: string, options: Options = {}): Promise<T> {
    return json(
      callRoute(this.transport, 'setup', 'cancelInstallationJob', { params: { id }, ...sent(options) }),
    )
  }
}
