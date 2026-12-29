import type { Delegation, MintDelegation } from '../credentials.js'
import {
  decodeAccountStatus,
  decodeLibraryProject,
  decodeMachine,
  decodePermissionCategories,
  decodePrincipalSummary,
  record,
  requiredAndOptionalKeys,
  type AccountProjectChoices,
  type AccountStatus,
  type LibraryProject,
  type MachineInfo,
  type PrincipalSummary,
  type SecretPresence,
  type SecretScope,
} from '../dinkster-wire.js'
import {
  callRoute,
  type RouteMethods,
  type RouteTransport,
} from '../http-endpoint.js'
import { fetchRequest } from '../request-failure.js'

type Project = { project: string; uid: string }
type Revision = { record: string; revision: number }
export interface HomeSetupStatus {
  dedicated: boolean
  signedIn: boolean
  pending: boolean
  enabled: boolean
  enrollment: string | null
  allowedUid: string | null
  approved: (Project & Revision & { outputId: string }) | null
}
export interface HomeRunReview {
  challenge: string
  outputId: string
  nodes: string[]
  targetChoices: string[]
}
export interface HomeShares {
  teams: { id: string; name: string }[]
  shares: ({ id: string; label: string; team: string } & (
    | (Revision & { project: string })
    | { computeLabel: string; compute: string[] }
  ))[]
}
export type HomeSetupWrite =
  | { operation: 'enable' | 'revoke' | 'withdraw-run' | 'sign-out' }
  | { operation: 'enroll'; name: string }
  | ({ operation: 'allow-project' } & Project)
  | ({ operation: 'approve-run'; challenge: string; outputId: string; targets: string[] } & Project & Revision)
  | ({ operation: 'share'; uid: string; team: string; email: string } & Revision)
  | { operation: 'unshare'; shareId: string }

interface HomeReads {
  status: HomeSetupStatus
  projects: { projects: (Project & { name: string })[] }
  workflows: { workflows: (Revision & { name: string })[] }
  'pending-run': HomeRunReview
  shares: HomeShares
}
type HomeRead = { operation: 'status' | 'projects' | 'shares' }
  | ({ operation: 'workflows' } & Project)
  | ({ operation: 'pending-run' } & Project & Revision)

/** Account and secret authority belongs to this engine and its current principal. */
export class IdentityRoutes implements RouteMethods<'identity'> {
  private accountGeneration = 0
  /** The read in flight, which every caller asking for the current account shares. */
  private accountRead:
    | { readonly generation: number; readonly status: Promise<AccountStatus> }
    | undefined
  /** The latest sign-in start, cancel or sign-out: the status it accepted, or undefined when it failed. */
  private accountChange: Promise<AccountStatus | undefined> | undefined

  constructor(
    private readonly transport: RouteTransport,
    private readonly onAccountStatus: (
      status: AccountStatus,
    ) => void = () => {},
    private readonly onSecretChanged: () => void = () => {},
  ) {}

  async remoteProjects(body: { operation: string; handle?: string; cursor?: string }, signal?: AbortSignal): Promise<unknown> {
    const response = await callRoute(this.transport, 'identity', 'remoteProjects', {
      body, cache: 'no-store', redirect: 'error', ...(signal ? { signal } : {}),
    })
    return response.json()
  }

  async homeSetup<T extends HomeRead | HomeSetupWrite>(body: T, signal: AbortSignal): Promise<
    T extends HomeRead ? HomeReads[T['operation']] : { ok: true }
  > {
    if (this.transport.baseUrl) throw new Error('Home setup requires the local origin')
    // Never attach an engine credential or follow a redirect with operator data.
    const response = await callRoute({ baseUrl: '', fetchFn: fetchRequest }, 'identity', 'homeSetup', {
      body, signal, cache: 'no-store', redirect: 'error',
    })
    return response.json()
  }

  async wsTicket(): Promise<{ ticket: string }> {
    const res = await callRoute(this.transport, 'identity', 'wsTicket', {})
    const body: unknown = await res.json()
    if (!record(body) || typeof body['ticket'] !== 'string')
      throw new Error('WebSocket authentication returned no ticket')
    return { ticket: body['ticket'] }
  }

  async authority(signal?: AbortSignal): Promise<unknown> {
    const res = await callRoute(this.transport, 'identity', 'authority', {
      cache: 'no-store',
      ...(signal === undefined ? {} : { signal }),
    })
    return res.json()
  }

  async principals(): Promise<readonly PrincipalSummary[]> {
    const res = await callRoute(this.transport, 'identity', 'principals', {})
    const value: unknown = await res.json()
    return Array.isArray(value)
      ? value
          .map(decodePrincipalSummary)
          .filter((p): p is PrincipalSummary => p !== undefined)
      : []
  }

  async permissions(
    principalId: string,
    changes: Readonly<Record<string, boolean>>,
  ): Promise<Readonly<Record<string, boolean>>> {
    const res = await callRoute(this.transport, 'identity', 'permissions', {
      params: { principalId },
      body: changes,
    })
    return decodePermissionCategories(await res.json())
  }

  async delegations(): Promise<readonly Delegation[]> {
    const res = await callRoute(this.transport, 'identity', 'delegations', {})
    return res.json()
  }

  async createDelegation(
    options: MintDelegation,
  ): Promise<{ token: string; id: string; expiresAt?: number }> {
    const res = await callRoute(
      this.transport,
      'identity',
      'createDelegation',
      { body: options, errorDetail: false },
    )
    return res.json()
  }

  async revokeDelegation(delegationId: string): Promise<void> {
    await callRoute(this.transport, 'identity', 'revokeDelegation', {
      params: { delegationId },
    })
  }

  async secretNames(): Promise<{
    names: readonly string[]
    canManageDeployment: boolean
  }> {
    try {
      const res = await callRoute(this.transport, 'identity', 'secretNames', {
        cache: 'no-store',
        redirect: 'error',
        errorDetail: false,
      })
      const raw: unknown = await res.json()
      if (
        !record(raw) ||
        !requiredAndOptionalKeys(raw, ['names', 'canManageDeployment'], []) ||
        typeof raw['canManageDeployment'] !== 'boolean' ||
        !Array.isArray(raw['names']) ||
        !raw['names'].every(
          (name: unknown) =>
            typeof name === 'string' &&
            name.length <= 128 &&
            /^[A-Za-z_]/.test(name) &&
            !/[^A-Za-z0-9_.-]/.test(name),
        )
      )
        throw new Error()
      return {
        names: raw['names'] as string[],
        canManageDeployment: raw['canManageDeployment'],
      }
    } catch {
      throw new Error('Cannot access secret. Try again')
    }
  }

  secret(name: string, signal?: AbortSignal): Promise<SecretPresence> {
    return this.secretRequest(name, 'secret', {
      ...(signal === undefined ? {} : { signal }),
    })
  }

  async writeSecret(
    name: string,
    value: string | null,
    scope: SecretScope = 'account',
  ): Promise<SecretPresence> {
    const presence = await this.secretRequest(name, 'writeSecret', {
      body: { value, scope },
    })
    this.onSecretChanged()
    return presence
  }

  async deleteSecret(
    name: string,
    scope: SecretScope = 'account',
  ): Promise<SecretPresence> {
    const presence = await this.secretRequest(name, 'deleteSecret', {
      query: { scope },
    })
    this.onSecretChanged()
    return presence
  }

  private async secretRequest(
    name: string,
    route: 'secret' | 'writeSecret' | 'deleteSecret',
    request: Omit<
      Parameters<typeof callRoute<'identity', 'secret'>>[3],
      'params' | 'rawBody'
    >,
  ): Promise<SecretPresence> {
    if (
      name.length > 128 ||
      !/^[A-Za-z_]/.test(name) ||
      /[^A-Za-z0-9_.-]/.test(name)
    )
      throw new Error('Choose a secret name')
    try {
      request.signal?.throwIfAborted()
      const res = await callRoute(this.transport, 'identity', route, {
        ...request,
        params: { name },
        cache: 'no-store',
        redirect: 'error',
        errorDetail: false,
      })
      const raw: unknown = await res.json()
      request.signal?.throwIfAborted()
      if (
        !record(raw) ||
        !requiredAndOptionalKeys(
          raw,
          ['name', 'set', 'source', 'fallback'],
          ['canManageDeployment'],
        ) ||
        (raw['canManageDeployment'] !== undefined &&
          typeof raw['canManageDeployment'] !== 'boolean') ||
        raw['name'] !== name ||
        typeof raw['set'] !== 'boolean' ||
        typeof raw['fallback'] !== 'boolean' ||
        (raw['source'] !== null &&
          raw['source'] !== 'account' &&
          raw['source'] !== 'deployment') ||
        raw['set'] !== (raw['source'] !== null) ||
        (raw['fallback'] && raw['source'] !== 'account')
      )
        throw new Error()
      return {
        name,
        set: raw['set'],
        source: raw['source'],
        fallback: raw['fallback'],
        canManageDeployment: raw['canManageDeployment'] === true,
      }
    } catch {
      // A remote error or transport exception must never reflect a submitted value.
      throw new Error('Cannot access secret. Try again')
    }
  }

  async machines(): Promise<readonly MachineInfo[]> {
    const res = await callRoute(this.transport, 'identity', 'machines', {
      cache: 'no-store',
    })
    const raw: unknown = await res.json()
    const machines =
      record(raw) && Array.isArray(raw['machines'])
        ? raw['machines'].map(decodeMachine)
        : undefined
    if (machines === undefined || machines.some((m) => m === undefined))
      throw new Error('Malformed machine catalog')
    return machines as MachineInfo[]
  }

  async trustMachine(
    name: string,
    machineId: string,
    trusted: boolean,
  ): Promise<MachineInfo> {
    const res = await callRoute(this.transport, 'identity', 'trustMachine', {
      params: { name },
      body: { machineId, trusted },
    })
    const machine = decodeMachine(await res.json())
    if (machine === undefined) throw new Error('Malformed machine trust')
    return machine
  }

  async stopMachineTrust(
    name: string,
    machineId: string,
  ): Promise<MachineInfo> {
    const res = await callRoute(
      this.transport,
      'identity',
      'stopMachineTrust',
      { params: { name }, body: { machineId } },
    )
    const machine = decodeMachine(await res.json())
    if (machine === undefined) throw new Error('Malformed machine trust')
    return machine
  }

  private acceptAccount(payload: unknown, generation: number): AccountStatus {
    if (generation !== this.accountGeneration)
      throw new DOMException('Account request superseded', 'AbortError')
    const status = decodeAccountStatus(payload)
    this.onAccountStatus(status)
    return status
  }

  /** The current account. Overlapping reads share one request; a caller's signal aborts only that caller. */
  account(signal?: AbortSignal): Promise<AccountStatus> {
    if (this.accountRead?.generation !== this.accountGeneration) {
      const read = {
        generation: this.accountGeneration,
        status: this.readAccount(this.accountGeneration).finally(() => {
          if (this.accountRead === read) this.accountRead = undefined
        }),
      }
      this.accountRead = read
    }
    const status = this.accountRead.status
    if (signal === undefined) return status
    if (signal.aborted) return Promise.reject(signal.reason)
    return new Promise((resolve, reject) => {
      const abort = (): void => reject(signal.reason)
      signal.addEventListener('abort', abort, { once: true })
      status
        .then(resolve, reject)
        .finally(() => signal.removeEventListener('abort', abort))
    })
  }

  private async readAccount(generation: number): Promise<AccountStatus> {
    for (;;) {
      const res = await callRoute(this.transport, 'identity', 'account', {
        cache: 'no-store',
      })
      const payload: unknown = await res.json()
      if (generation === this.accountGeneration)
        return this.acceptAccount(payload, generation)
      // A sign-in start, cancel or sign-out answered after this read was
      // sent, so the status it accepted is the current one.
      const change = this.accountChange
      const changed = await change
      if (changed !== undefined && change === this.accountChange) return changed
      generation = this.accountGeneration
    }
  }

  /** Records a sign-in start, cancel or sign-out as the latest account change. */
  private changeAccount(change: Promise<AccountStatus>): void {
    this.accountChange = change.then(
      (status) => status,
      () => undefined,
    )
  }

  startAccountSignIn(
    signal?: AbortSignal,
  ): Promise<AccountStatus & { readonly authorizationUrl: string }> {
    const start = this.sendAccountSignIn(++this.accountGeneration, signal)
    this.changeAccount(
      start.then(
        ({ authorizationUrl: _authorizationUrl, ...status }) => status,
      ),
    )
    return start
  }

  private async sendAccountSignIn(
    generation: number,
    signal: AbortSignal | undefined,
  ): Promise<AccountStatus & { readonly authorizationUrl: string }> {
    const res = await callRoute(
      this.transport,
      'identity',
      'startAccountSignIn',
      {
        body: {},
        cache: 'no-store',
        ...(signal === undefined ? {} : { signal }),
      },
    )
    const payload: unknown = await res.json()
    if (
      !record(payload) ||
      typeof payload['authorizationUrl'] !== 'string' ||
      !/^https?:\/\//.test(payload['authorizationUrl'])
    )
      throw new Error('Malformed account sign-in')
    return {
      ...this.acceptAccount(payload, generation),
      authorizationUrl: payload['authorizationUrl'],
    }
  }

  cancelAccountSignIn(signal?: AbortSignal): Promise<AccountStatus> {
    const generation = ++this.accountGeneration
    const cancel = (async () => {
      const res = await callRoute(
        this.transport,
        'identity',
        'cancelAccountSignIn',
        { cache: 'no-store', ...(signal === undefined ? {} : { signal }) },
      )
      return this.acceptAccount(await res.json(), generation)
    })()
    this.changeAccount(cancel)
    return cancel
  }

  async accountSignInCode(signal?: AbortSignal): Promise<string> {
    const res = await callRoute(
      this.transport,
      'identity',
      'accountSignInCode',
      {
        body: {},
        cache: 'no-store',
        ...(signal === undefined ? {} : { signal }),
      },
    )
    const payload: unknown = await res.json()
    if (
      !record(payload) ||
      typeof payload['code'] !== 'string' ||
      !/^[A-Z0-9]+(?:-[A-Z0-9]+)*$/.test(payload['code'])
    )
      throw new Error('Malformed account sign-in code')
    return payload['code']
  }

  signOutAccount(signal?: AbortSignal): Promise<AccountStatus> {
    const generation = ++this.accountGeneration
    const signOut = (async () => {
      const res = await callRoute(
        this.transport,
        'identity',
        'signOutAccount',
        {
          body: {},
          cache: 'no-store',
          ...(signal === undefined ? {} : { signal }),
        },
      )
      return this.acceptAccount(await res.json(), generation)
    })()
    this.changeAccount(signOut)
    return signOut
  }

  async accountProjects(signal?: AbortSignal): Promise<AccountProjectChoices> {
    const res = await callRoute(this.transport, 'identity', 'accountProjects', {
      cache: 'no-store',
      ...(signal === undefined ? {} : { signal }),
    })
    const raw: unknown = await res.json()
    const invalid = () => new Error('Malformed account project choices')
    if (
      !record(raw) ||
      typeof raw['issuer'] !== 'string' ||
      !/^https?:\/\/[^\s]+$/.test(raw['issuer']) ||
      !Array.isArray(raw['projects'])
    )
      throw invalid()
    const projects = raw['projects'].map((row: unknown) => {
      if (
        !record(row) ||
        typeof row['id'] !== 'string' ||
        !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(
          row['id'],
        ) ||
        !(
          row['displayName'] === null ||
          (typeof row['displayName'] === 'string' &&
            row['displayName'].trim().length > 0)
        )
      )
        throw invalid()
      return { id: row['id'], displayName: row['displayName'] }
    })
    return { issuer: raw['issuer'], projects }
  }

  async linkAccountProject(
    id: string,
    accountProject: string | null,
    revision: number,
    signal?: AbortSignal,
  ): Promise<LibraryProject> {
    const res = await callRoute(
      this.transport,
      'identity',
      'linkAccountProject',
      {
        params: { project: id },
        body: { revision, accountProject },
        cache: 'no-store',
        ...(signal === undefined ? {} : { signal }),
      },
    )
    const payload: unknown = await res.json()
    const project = decodeLibraryProject(
      record(payload) ? payload['project'] : undefined,
    )
    if (project.id !== id) throw new Error('Library returned another project')
    if (project.deleted) throw new Error('Project is unavailable')
    if (
      project.accountProject === undefined ||
      (accountProject === null
        ? project.accountProject !== null
        : project.accountProject?.id !== accountProject)
    )
      throw new Error('Library returned another account link')
    return project
  }
}
