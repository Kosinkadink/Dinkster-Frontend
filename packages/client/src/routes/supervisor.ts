import {
  callRoute,
  type RouteMethods,
  type SupervisorTransport,
} from '../http-endpoint.js'

/**
 * Status answers a client reads as "no supervisor here": a standalone engine
 * has no /supervisor routes.
 */
export const SUPERVISOR_ABSENT_STATUSES: readonly number[] = [404, 410]

/** The supervisor protocol: status and engine restart. */
export class SupervisorRoutes implements RouteMethods<'supervisor'> {
  constructor(private readonly transport: SupervisorTransport) {}

  /** The status answer; a standalone engine's 404 or 410 returns unread. */
  status(
    options: {
      readonly signal?: AbortSignal | undefined
      readonly headers?: Readonly<Record<string, string>> | undefined
    } = {},
  ): Promise<Response> {
    return callRoute(this.transport, 'supervisor', 'status', {
      cache: 'no-store',
      expectedStatuses: SUPERVISOR_ABSENT_STATUSES,
      ...(options.signal === undefined ? {} : { signal: options.signal }),
      ...(options.headers === undefined ? {} : { headers: options.headers }),
    })
  }

  /**
   * Restart the open engine; a refusal throws its message or code, and
   * `logDetail` also records the message in the Log.
   */
  async restartEngine(options: { readonly logDetail?: true } = {}): Promise<void> {
    await callRoute(this.transport, 'supervisor', 'restartEngine', options)
  }
}
