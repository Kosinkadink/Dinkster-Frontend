import {
  callRoute,
  type RouteMethods,
  type SupervisorTransport,
} from '../http-endpoint.js'

/**
 * Home's own routes: the open engine, a project's installation and Files
 * folder, and the node table Home recorded from a project's last engine.
 */
export class HomeRoutes implements RouteMethods<'home'> {
  constructor(private readonly transport: SupervisorTransport) {}

  /** Open or switch the installation whose engine Home runs; answers Home's status. */
  async openEngine(installation: {
    readonly root: string
    readonly engine?: string
  }): Promise<unknown> {
    const response = await callRoute(this.transport, 'home', 'openEngine', {
      body: installation,
    })
    return response.json()
  }

  /** Stop the open engine; `logDetail` records the refusal's message in the Log. */
  async stopEngine(options: { readonly logDetail?: true } = {}): Promise<void> {
    await callRoute(this.transport, 'home', 'stopEngine', options)
  }

  /** The open installation's engine log answer, for the caller to check its shape. */
  engineLog(): Promise<Response> {
    return callRoute(this.transport, 'home', 'engineLog', {})
  }

  /** Show the project's Files folder in this machine's file manager. */
  async openProjectFolder(project: string): Promise<void> {
    await callRoute(this.transport, 'home', 'openProjectFolder', {
      params: { project },
    })
  }

  /** The installation the project opens in; `root` is null when it has none. */
  async projectInstallation(
    project: string,
  ): Promise<{ readonly root: string | null; readonly installationId?: unknown }> {
    const response = await callRoute(this.transport, 'home', 'projectInstallation', {
      params: { project },
      cache: 'no-store',
    })
    return (await response.json()) as {
      readonly root: string | null
      readonly installationId?: unknown
    }
  }

  /** Choose the installation the project opens in, at the project's revision. */
  async setProjectInstallation(
    project: string,
    choice: { readonly root: string; readonly revision: number },
  ): Promise<void> {
    await callRoute(this.transport, 'home', 'setProjectInstallation', {
      params: { project },
      body: choice,
    })
  }

  /**
   * The recorded node table, revalidated with `ifNoneMatch`. A 304 and the
   * 404 of a backend with no table (or no Home) return unread.
   */
  provisionalNodes(options: {
    readonly project?: string | undefined
    readonly ifNoneMatch?: string | undefined
  }): Promise<Response> {
    return callRoute(this.transport, 'home', 'provisionalNodes', {
      ...(options.project === undefined ? {} : { query: { project: options.project } }),
      ...(options.ifNoneMatch === undefined
        ? {}
        : { headers: { 'If-None-Match': options.ifNoneMatch } }),
      expectedStatuses: [304, 404],
    })
  }
}
