import {
  callRoute,
  type RouteMethods,
  type SupervisorTransport,
} from '../http-endpoint.js'
import type { LibraryProject } from '../dinkster-wire.js'
import { requestFailure } from '../request-failure.js'

/** A machine-local choice, separate from the portable project's run history. */
export interface ProjectInstallationChoice {
  readonly project: LibraryProject
  readonly preferredEnvironmentId: string | null
  readonly root: string | null
  readonly installationId?: string
}

export interface ProjectRecoveryScope {
  readonly personId: string
  readonly projectUid: string
  readonly slot: string
}

export interface ProjectRecoveryState extends ProjectRecoveryScope {
  readonly bindingId: string
  readonly revision: string | null
  readonly draft: string | null
}

export interface ProjectRecoveryPage {
  readonly personId: string
  readonly projectUid: string
  readonly slots: readonly ProjectRecoveryState[]
  readonly next: string | null
}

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

  /** Private drafts never follow redirects or travel to another origin. */
  async listRecovery(project: string, scope: Omit<ProjectRecoveryScope, 'slot'>, after?: string): Promise<ProjectRecoveryPage> {
    this.requireSameOriginRecovery()
    const response = await callRoute(this.transport, 'home', 'listRecovery', {
      params: { project }, body: { ...scope, ...(after === undefined ? {} : { after }) },
      redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(10_000),
      expectedStatuses: [403, 404, 409, 413, 503],
    })
    if (!response.ok) throw await requestFailure(response)
    const value = await response.json() as Partial<ProjectRecoveryPage> | null
    if (value === null || value.personId !== scope.personId || value.projectUid !== scope.projectUid ||
      !Array.isArray(value.slots) || !(value.next === null || typeof value.next === 'string')) {
      throw new Error('Malformed workflow recovery list')
    }
    const slots = value.slots.map(slot => {
      if (typeof slot?.slot !== 'string' || slot.slot === '' || typeof slot.bindingId !== 'string' ||
        slot.bindingId === '' || typeof slot.revision !== 'string' || typeof slot.draft !== 'string') {
        throw new Error('Malformed workflow recovery slot')
      }
      return { ...slot, ...scope }
    })
    return { ...scope, slots, next: value.next }
  }

  /** Read only after acquiring the browser slot; discovery is not a lease. */
  async readRecovery(project: string, scope: ProjectRecoveryScope): Promise<ProjectRecoveryState> {
    this.requireSameOriginRecovery()
    const response = await callRoute(this.transport, 'home', 'readRecovery', {
      params: { project }, body: scope, redirect: 'error', cache: 'no-store',
      signal: AbortSignal.timeout(10_000), expectedStatuses: [403, 404, 409, 413, 503],
    })
    return this.recoveryAnswer(response, scope)
  }

  /** Compare-and-swap includes the library binding, even for the first write. */
  async writeRecovery(project: string, state: ProjectRecoveryState): Promise<ProjectRecoveryState> {
    this.requireSameOriginRecovery()
    const { revision, ...body } = state
    const response = await callRoute(this.transport, 'home', 'writeRecovery', {
      params: { project }, body: { ...body, expectedRevision: revision },
      redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(10_000),
      expectedStatuses: [403, 404, 409, 413, 503],
    })
    const answer = await this.recoveryAnswer(response, state)
    if (answer.bindingId !== state.bindingId) throw new Error('Workflow recovery binding changed')
    return answer
  }

  private requireSameOriginRecovery(): void {
    const origin = globalThis.location?.origin
    if (this.transport.baseUrl !== '' && (origin === undefined ||
      new URL(this.transport.baseUrl, origin).origin !== origin)) {
      throw new Error('Workflow recovery requires the current Home origin')
    }
  }

  private async recoveryAnswer(response: Response, scope: ProjectRecoveryScope): Promise<ProjectRecoveryState> {
    if (!response.ok) throw await requestFailure(response)
    const value = await response.json() as Partial<ProjectRecoveryState> | null
    if (value === null || value.personId !== scope.personId || value.projectUid !== scope.projectUid ||
      value.slot !== scope.slot || typeof value.bindingId !== 'string' || value.bindingId === '' ||
      !(value.revision === null || typeof value.revision === 'string') ||
      !(value.draft === null || typeof value.draft === 'string')) {
      throw new Error('Malformed workflow recovery response')
    }
    return value as ProjectRecoveryState
  }

  /** Show the project's Files folder in this machine's file manager. */
  async openProjectFolder(project: string): Promise<void> {
    await callRoute(this.transport, 'home', 'openProjectFolder', {
      params: { project },
    })
  }

  /** The local preference; a missing or unchosen installation has no root. */
  async projectInstallation(
    project: string,
  ): Promise<ProjectInstallationChoice> {
    const response = await callRoute(this.transport, 'home', 'projectInstallation', {
      params: { project },
      cache: 'no-store',
    })
    return (await response.json()) as ProjectInstallationChoice
  }

  /** Remember a local run target without changing the project or its revision. */
  async setProjectInstallation(
    project: string,
    choice: { readonly root: string; readonly revision: number },
  ): Promise<ProjectInstallationChoice> {
    const response = await callRoute(this.transport, 'home', 'setProjectInstallation', {
      params: { project },
      body: choice,
    })
    return (await response.json()) as ProjectInstallationChoice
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
