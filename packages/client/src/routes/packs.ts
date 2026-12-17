import {
  decodePackSettings,
  PackInstallError,
  PackPreparationError,
  record,
  responsePayload,
  type PackInstallPlan,
  type PackInstallResult,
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

/** Settings and reviewed installation belong to the selected engine. */
export class PacksRoutes implements RouteMethods<'packs'> {
  constructor(private readonly transport: RouteTransport) {}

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
    route: 'prepare' | 'preparationStatus' | 'preparationCancel' | 'apply',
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
    packs: readonly { readonly pack: string; readonly version: string }[],
    signal?: AbortSignal,
    scope?: 'every-project' | 'only-project',
  ): Promise<Record<string, unknown>> {
    return this.installRequest(
      'prepare',
      {
        packs: packs.map(({ pack, version }) => ({ pack, version })),
        ...(scope === undefined ? {} : { scope }),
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

  /** Request a review with terminal commands or a gateway confirmation; never apply. */
  async planInstall(
    packs: readonly { readonly pack: string; readonly version: string }[],
    signal?: AbortSignal,
    onProgress?: (progress: PackPreparationProgress) => void,
    scope?: 'every-project' | 'only-project',
  ): Promise<PackInstallPlan> {
    let preparation: string | undefined
    let abandoned = false
    let cancelSent = false
    const cancel = () => {
      if (!preparation || cancelSent) return
      cancelSent = true
      void requestWithDeadline(
        (deadline) => this.preparationCancel(preparation!, deadline),
        'Pack preparation cancellation could not be acknowledged. Read-only cleanup may still be running.',
      ).catch(() => undefined)
    }
    let body: Record<string, unknown>
    try {
      let snapshot = await requestWithDeadline(
        async (deadline) => {
          const started = await this.prepare(packs, deadline, scope)
          if (typeof started['preparation'] === 'string')
            preparation = started['preparation']
          if (abandoned || signal?.aborted) cancel()
          return started
        },
        'Pack preparation could not be acknowledged within 30 seconds. No installation was confirmed.',
        signal,
      )
      while (true) {
        signal?.throwIfAborted()
        if (!preparation || snapshot['preparation'] !== preparation)
          throw new Error('Malformed pack preparation identity')
        const raw = snapshot['progress']
        if (typeof raw !== 'object' || raw === null || Array.isArray(raw))
          throw new Error('Malformed pack preparation progress')
        const progress = raw as Record<string, unknown>
        if (
          typeof progress['stage'] !== 'string' ||
          !['sequence', 'completed', 'total'].every(
            (key) =>
              Number.isSafeInteger(progress[key]) &&
              (progress[key] as number) >= 0,
          )
        )
          throw new Error('Malformed pack preparation progress')
        onProgress?.(progress as unknown as PackPreparationProgress)
        signal?.throwIfAborted()
        if (snapshot['state'] === 'ready') {
          const result = snapshot['result']
          if (
            typeof result !== 'object' ||
            result === null ||
            Array.isArray(result)
          )
            throw new Error('Malformed pack preparation result')
          body = result as Record<string, unknown>
          break
        }
        if (snapshot['state'] === 'failed') {
          const error = snapshot['error']
          throw new PackPreparationError(
            error === 'preparation-stalled'
              ? 'Pack preparation reported no progress for 120 seconds. No installation was confirmed.'
              : error === 'preparation-expired'
                ? 'Pack preparation exceeded 30 minutes. No installation was confirmed.'
                : 'Pack preparation failed. No installation was confirmed. Request a new review after checking the host diagnostics.',
            error === 'preparation-stalled' || error === 'preparation-expired'
              ? error
              : 'preparation-failed',
          )
        }
        if (snapshot['state'] === 'cancelled')
          throw new PackPreparationError(
            'Pack preparation was cancelled. No installation was confirmed.',
            'preparation-cancelled',
          )
        if (snapshot['state'] !== 'preparing')
          throw new Error('Malformed pack preparation state')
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
        snapshot = await requestWithDeadline(
          (deadline) => this.preparationStatus(preparation!, deadline),
          'Pack preparation status is unavailable after 30 seconds. No installation was confirmed; read-only cleanup may still be running.',
          signal,
        )
      }
    } catch (error) {
      abandoned = true
      cancel()
      throw error
    }
    const plan = body['plan']
    const confirmation = body['confirmation']
    const commands = body['commands']
    const terminal =
      Array.isArray(commands) &&
      commands.length > 0 &&
      commands.every(
        (command): command is string =>
          typeof command === 'string' && command.trim().length > 0,
      )
    const gateway = typeof confirmation === 'string' && confirmation.length > 0
    if (
      !(
        (terminal && confirmation === undefined) ||
        (gateway && commands === undefined)
      ) ||
      typeof body['review'] !== 'string' ||
      !Number.isSafeInteger(body['expiresInSeconds']) ||
      (body['expiresInSeconds'] as number) <= 0 ||
      typeof plan !== 'object' ||
      plan === null ||
      Array.isArray(plan)
    ) {
      cancel()
      throw new Error('Malformed pack installation plan response')
    }
    const changes = (plan as Record<string, unknown>)['packChanges']
    if (
      changes !== undefined &&
      changes !== null &&
      (!Array.isArray(changes) ||
        changes.some((raw: unknown) => {
          if (typeof raw !== 'object' || raw === null || Array.isArray(raw))
            return true
          const row = raw as Record<string, unknown>
          return (
            typeof row['pack'] !== 'string' ||
            row['pack'].length === 0 ||
            typeof row['kind'] !== 'string' ||
            !['added', 'removed', 'changed'].includes(row['kind']) ||
            typeof row['sourceChanged'] !== 'boolean' ||
            typeof row['dependenciesChanged'] !== 'boolean'
          )
        }) ||
        new Set(changes.map((row: { pack: string }) => row.pack)).size !==
          changes.length)
    ) {
      cancel()
      throw new Error('Malformed pack installation impact')
    }
    return {
      ...(terminal
        ? { commands: commands as string[] }
        : { confirmation: confirmation as string }),
      plan: plan as PackInstallPlan['plan'],
      review: body['review'],
      expiresInSeconds: body['expiresInSeconds'] as number,
    }
  }

  /** Apply only a human-confirmed token, without retrying a possibly completed mutation. */
  async apply(
    confirmation: string,
    signal?: AbortSignal,
  ): Promise<PackInstallResult> {
    const body = await this.installRequest('apply', { confirmation }, signal)
    const raw = body['activation']
    const invalid = () =>
      new Error('Malformed pack installation activation response')
    if (
      !Number.isSafeInteger(body['generation']) ||
      (body['generation'] as number) < 1 ||
      typeof raw !== 'object' ||
      raw === null ||
      Array.isArray(raw)
    )
      throw invalid()
    const activation = raw as Record<string, unknown>
    const failed = activation['failed']
    if (
      !Number.isSafeInteger(activation['epoch']) ||
      (activation['epoch'] as number) < 0 ||
      activation['generation'] !== body['generation'] ||
      activation['rolledBack'] !== false ||
      typeof failed !== 'object' ||
      failed === null ||
      Array.isArray(failed) ||
      Object.keys(failed).length !== 0 ||
      !['added', 'removed', 'reloaded', 'unchanged'].every(
        (key) =>
          Array.isArray(activation[key]) &&
          (activation[key] as unknown[]).every(
            (pack) => typeof pack === 'string',
          ),
      )
    )
      throw invalid()
    return {
      generation: body['generation'] as number,
      activation: {
        epoch: activation['epoch'] as number,
        added: activation['added'] as string[],
        removed: activation['removed'] as string[],
        reloaded: activation['reloaded'] as string[],
        unchanged: activation['unchanged'] as string[],
      },
    }
  }
}
