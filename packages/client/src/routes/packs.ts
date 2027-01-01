import {
  decodeLibraryProject,
  decodePackSettings,
  PackInstallError,
  PackPreparationError,
  record,
  responsePayload,
  type PackInstallPlan,
  type PackInstallResult,
  type PackInstallSelection,
  type PackPreparationProgress,
  type PackSettings,
} from '../dinkster-wire.js'
import {
  callRoute,
  type RouteMethods,
  type RouteTransport,
} from '../http-endpoint.js'
import { requestWithDeadline } from '../request-deadline.js'
import { RequestFailure } from '../request-failure.js'

export interface PackReconnectTarget {
  readonly basePath: string
  readonly project: string
  readonly installationId: string
  readonly engine: 'main'
  readonly instance: string
  readonly authentication: 'target-required'
}

/** Settings and reviewed installation belong to the selected engine. */
export class PacksRoutes implements RouteMethods<'packs'> {
  constructor(private readonly transport: RouteTransport) {}

  async providers(nodeType: string, signal?: AbortSignal): Promise<readonly { readonly pack: string; readonly version: string }[]> {
    const response = await callRoute(this.transport, 'packs', 'providers', {
      body: { nodeType },
      ...(signal === undefined ? {} : { signal }),
    })
    const body: unknown = await response.json()
    if (!record(body) || body['nodeType'] !== nodeType || !Array.isArray(body['providers']))
      throw new Error('Malformed node provider response')
    const packs = new Set<string>()
    return body['providers'].map((row: unknown) => {
      if (!record(row) || typeof row['pack'] !== 'string' || !row['pack'].trim() ||
        typeof row['version'] !== 'string' || !row['version'].trim() || packs.has(row['pack']))
        throw new Error('Malformed node provider response')
      packs.add(row['pack'])
      return { pack: row['pack'], version: row['version'] }
    })
  }

  async settings(packId: string): Promise<PackSettings> {
    const res = await callRoute(this.transport, 'packs', 'settings', {
      params: { packId },
    })
    return this.decodeSettings(await res.json())
  }

  async updateSettings(
    packId: string,
    values: Readonly<Record<string, string | number | boolean>>,
  ): Promise<PackSettings> {
    const res = await callRoute(this.transport, 'packs', 'updateSettings', {
      params: { packId },
      body: values,
    })
    return this.decodeSettings(await res.json())
  }

  private decodeSettings(value: unknown): PackSettings {
    const decoded = decodePackSettings(value)
    if (decoded === undefined)
      throw new Error('pack settings response is malformed')
    return decoded
  }

  private async installRequest(
    route: 'prepare' | 'preparationStatus' | 'preparationCancel' | 'apply' | 'reconnect',
    body: unknown,
    signal?: AbortSignal,
  ): Promise<Record<string, unknown>> {
    const response = await callRoute(this.transport, 'packs', route, {
      body,
      ...(signal === undefined ? {} : { signal }),
    }).catch((error: unknown) => {
      if (error instanceof RequestFailure && error.status !== undefined)
        throw new PackInstallError(
          error.status,
          record(error.body) ? error.body : undefined,
        )
      throw error
    })
    const payload = await responsePayload(response)
    if (payload === undefined)
      throw new Error(`Malformed pack installation ${route} response`)
    return payload
  }

  prepare(
    packs: readonly { readonly pack: string; readonly version: string | null }[],
    selection: PackInstallSelection,
    signal?: AbortSignal,
  ): Promise<Record<string, unknown>> {
    return this.installRequest(
      'prepare',
      {
        packs: packs.map(({ pack, version }) => ({ pack, version })),
        project: selection.project,
        revision: selection.revision,
        scope: selection.scope,
      },
      signal,
    )
  }

  preparationStatus(
    preparation: string,
    signal?: AbortSignal,
  ): Promise<Record<string, unknown>> {
    return this.installRequest('preparationStatus', { preparation }, signal)
  }

  preparationCancel(
    preparation: string,
    signal?: AbortSignal,
  ): Promise<Record<string, unknown>> {
    return this.installRequest('preparationCancel', { preparation }, signal)
  }

  reconnect(preparation: string, signal?: AbortSignal): Promise<Record<string, unknown>> {
    return this.installRequest('reconnect', { preparation }, signal)
  }

  /** Retry reconnect explicitly; an unanswered acknowledgement only retries status reads. */
  async reconnectTarget(preparation: string, project: string, signal?: AbortSignal): Promise<PackReconnectTarget> {
    let snapshot: Record<string, unknown> | undefined
    try {
      snapshot = await requestWithDeadline(
        (deadline) => this.reconnect(preparation, deadline),
        'Installation reconnect acknowledgement is unavailable.',
        signal,
      )
    } catch (error) {
      signal?.throwIfAborted()
      if (error instanceof PackInstallError && ![502, 503, 504].includes(error.status)) throw error
    }
    const expires = performance.now() + 120_000
    while (true) {
      signal?.throwIfAborted()
      if (snapshot !== undefined) {
        const target = snapshot['reconnect']
        if (snapshot['preparation'] !== preparation || snapshot['state'] !== 'applied' || !record(target) || target['project'] !== project)
          throw new Error('Malformed installation reconnect response')
        if (target['state'] === 'failed') throw new Error('Installation completed, but reconnect failed.')
        if (target['state'] === 'available') {
          if (target['basePath'] !== `/api/packs/install/targets/${encodeURIComponent(preparation)}` ||
            typeof target['installationId'] !== 'string' || !target['installationId'] ||
            target['engine'] !== 'main' || typeof target['instance'] !== 'string' || !target['instance'] ||
            target['authentication'] !== 'target-required') throw new Error('Malformed installation reconnect target')
          return target as unknown as PackReconnectTarget
        }
        if (target['state'] !== 'starting') throw new Error('Malformed installation reconnect state')
      }
      if (performance.now() >= expires) throw new Error('Installation completed, but reconnect did not settle.')
      await new Promise<void>((resolve) => setTimeout(resolve, 1000))
      try {
        snapshot = await requestWithDeadline((deadline) => this.preparationStatus(preparation, deadline), 'Installation reconnect status is unavailable.', signal)
      } catch (error) {
        signal?.throwIfAborted()
        if (error instanceof PackInstallError && ![502, 503, 504].includes(error.status)) throw error
        snapshot = undefined
      }
    }
  }

  private async waitForJob(
    preparation: string,
    snapshot: Record<string, unknown> | undefined,
    phase: 'ready' | 'applied',
    signal?: AbortSignal,
    onProgress?: (progress: PackPreparationProgress) => void,
  ): Promise<Record<string, unknown>> {
    const expires = performance.now() + 30 * 60_000
    while (true) {
      signal?.throwIfAborted()
      if (snapshot !== undefined) {
        if (snapshot['preparation'] !== preparation)
          throw new Error('Malformed pack preparation identity')
        const progress = snapshot['progress']
        if (progress != null) {
          if (
            !record(progress) ||
            typeof progress['stage'] !== 'string' ||
            !Number.isSafeInteger(progress['completed']) ||
            (progress['completed'] as number) < 0 ||
            (progress['total'] !== null &&
              (!Number.isSafeInteger(progress['total']) ||
                (progress['total'] as number) < 0))
          )
            throw new Error('Malformed pack preparation progress')
          onProgress?.(progress as unknown as PackPreparationProgress)
        }
        if (snapshot['state'] === phase) {
          if (!record(snapshot['result']))
            throw new Error('Malformed pack installation result')
          return snapshot['result']
        }
        if (
          snapshot['state'] === 'failed' ||
          snapshot['state'] === 'cancelled'
        ) {
          const error = snapshot['error']
          const cancelled = snapshot['state'] === 'cancelled'
          throw new PackPreparationError(
            phase === 'applied'
              ? 'Pack installation did not complete. Check the host diagnostics before requesting a new review.'
              : cancelled
                ? 'Pack preparation was cancelled. No installation was confirmed.'
                : error === 'preparation-stalled'
                  ? 'Pack preparation reported no progress for 120 seconds. No installation was confirmed.'
                  : error === 'preparation-expired'
                    ? 'Pack preparation exceeded 30 minutes. No installation was confirmed.'
                    : 'Pack preparation failed. No installation was confirmed. Request a new review after checking the host diagnostics.',
            cancelled
              ? 'preparation-cancelled'
              : typeof error === 'string'
                ? error
                : 'preparation-failed',
          )
        }
        if (
          !['preparing', 'applying', 'cancelling'].includes(
            String(snapshot['state']),
          )
        )
          throw new Error('Malformed pack preparation state')
      }
      if (performance.now() >= expires)
        throw new Error(
          'Pack installation status did not settle within 30 minutes. Do not install again before checking its status.',
        )
      await new Promise<void>((resolve, reject) => {
        const abort = () => {
          clearTimeout(timer)
          reject(signal!.reason)
        }
        const timer = setTimeout(() => {
          signal?.removeEventListener('abort', abort)
          resolve()
        }, 1000)
        signal?.addEventListener('abort', abort, { once: true })
        if (signal?.aborted) abort()
      })
      try {
        snapshot = await requestWithDeadline(
          (deadline) => this.preparationStatus(preparation, deadline),
          'Pack installation status is unavailable.',
          signal,
        )
      } catch (error) {
        signal?.throwIfAborted()
        // Home keeps the job while engines are replaced. Retry reads, never Apply.
        if (phase !== 'applied') throw error
        if (
          error instanceof PackInstallError &&
          ![502, 503, 504].includes(error.status)
        )
          throw new Error(
            'Pack installation status is unavailable. Do not install again before checking its status.',
            { cause: error },
          )
        snapshot = undefined
      }
    }
  }

  /** Retain an exact, project-bound review. Home alone chooses separate destinations. */
  async planInstall(
    packs: readonly { readonly pack: string; readonly version: string | null }[],
    selection: PackInstallSelection,
    signal?: AbortSignal,
    onProgress?: (progress: PackPreparationProgress) => void,
  ): Promise<PackInstallPlan> {
    let preparation: string | undefined
    let abandoned = false
    let cancelSent = false
    const cancel = () => {
      if (!preparation || cancelSent) return
      cancelSent = true
      void requestWithDeadline((deadline) =>
        this.preparationCancel(preparation!, deadline),
      ).catch(() => undefined)
    }
    try {
      const snapshot = await requestWithDeadline(
        async (deadline) => {
          const started = await this.prepare(packs, selection, deadline)
          if (
            typeof started['preparation'] === 'string' &&
            started['preparation']
          )
            preparation = started['preparation']
          if (abandoned || signal?.aborted) cancel()
          return started
        },
        'Pack preparation could not be acknowledged. No installation was confirmed.',
        signal,
      )
      if (!preparation) throw new Error('Malformed pack preparation identity')
      const body = await this.waitForJob(
        preparation,
        snapshot,
        'ready',
        signal,
        onProgress,
      )
      const plan = body['plan']
      if (
        !record(plan) ||
        body['commands'] !== undefined ||
        typeof body['confirmation'] !== 'string' ||
        !body['confirmation'] ||
        body['scope'] !== selection.scope ||
        typeof body['review'] !== 'string' ||
        !Number.isSafeInteger(body['expiresInSeconds']) ||
        (body['expiresInSeconds'] as number) <= 0
      )
        throw new Error('Malformed pack installation plan response')
      const sources = plan['sources']
      if (sources !== undefined || packs.some(({ version }) => version === null)) {
        if (!record(sources) || !Array.isArray(sources['packs']))
          throw new Error('Malformed pack installation selection')
        const selected = new Map<string, string | null>()
        for (const row of sources['packs']) {
          if (!record(row) || typeof row['pack'] !== 'string' || !row['pack'] ||
            (row['version'] !== null && typeof row['version'] !== 'string') || row['version'] === '' ||
            selected.has(row['pack'])) throw new Error('Malformed pack installation selection')
          selected.set(row['pack'], row['version'])
        }
        if (packs.some(({ pack, version }) => !selected.get(pack)?.trim() || version !== null && selected.get(pack) !== version))
          throw new Error('Pack installation selection does not match the request')
      }
      const changes = plan['packChanges']
      if (
        changes != null &&
        (!Array.isArray(changes) ||
          changes.some(
            (row: unknown) =>
              !record(row) ||
              typeof row['pack'] !== 'string' ||
              !row['pack'] ||
              typeof row['kind'] !== 'string' ||
              !['added', 'removed', 'changed'].includes(row['kind']) ||
              typeof row['sourceChanged'] !== 'boolean' ||
              typeof row['dependenciesChanged'] !== 'boolean',
          ) ||
          new Set(changes.map((row: { pack: string }) => row.pack)).size !==
            changes.length)
      )
        throw new Error('Malformed pack installation impact')
      return {
        preparation,
        confirmation: body['confirmation'],
        scope: selection.scope,
        plan: plan as PackInstallPlan['plan'],
        review: body['review'],
        expiresInSeconds: body['expiresInSeconds'] as number,
      }
    } catch (error) {
      abandoned = true
      cancel()
      throw error
    }
  }

  /** Confirm once, then observe that same Home-owned job even after a lost acknowledgement. */
  async apply(
    review: Pick<PackInstallPlan, 'preparation' | 'confirmation' | 'scope'>,
    signal?: AbortSignal,
    onProgress?: (progress: PackPreparationProgress) => void,
  ): Promise<PackInstallResult> {
    let snapshot: Record<string, unknown> | undefined
    try {
      snapshot = await requestWithDeadline(
        (deadline) =>
          this.installRequest(
            'apply',
            {
              preparation: review.preparation,
              confirmation: review.confirmation,
              scope: review.scope,
            },
            deadline,
          ),
        'Pack installation acknowledgement is unavailable. Checking its retained status.',
        signal,
      )
    } catch (error) {
      signal?.throwIfAborted()
      if (
        error instanceof PackInstallError &&
        ![502, 503, 504].includes(error.status)
      )
        throw error
    }
    const body = await this.waitForJob(
      review.preparation,
      snapshot,
      'applied',
      signal,
      onProgress,
    )
    if (
      !Number.isSafeInteger(body['current']) ||
      (body['current'] as number) < 1 ||
      body['status'] !== 'applied'
    )
      throw new Error('Malformed pack installation completion response')
    const current = body['current'] as number
    if (review.scope === 'every-project') return { current }
    const project = decodeLibraryProject(body['project'])
    const environment = body['environment']
    if (
      project === undefined ||
      typeof body['preferredEnvironmentId'] !== 'string' ||
      !body['preferredEnvironmentId'] ||
      !record(environment) ||
      environment['id'] !== body['preferredEnvironmentId'] ||
      environment['snapshot'] !== String(current) ||
      typeof body['destination'] !== 'string' ||
      !body['destination']
    )
      throw new Error('Malformed pack installation completion response')
    return {
      current,
      project,
      destination: body['destination'],
      preferredEnvironmentId: body['preferredEnvironmentId'],
      environment: {
        id: body['preferredEnvironmentId'],
        snapshot: String(current),
      },
    }
  }
}
