import {
  decodeModelDownloadJob,
  decodeModelDownloadJobs,
  decodeModelDownloadPlan,
  decodeModelPresence,
  ModelDownloadBusyError,
  type ModelDownloadJob,
  type ModelDownloadPlan,
  type ModelDownloadRequirement,
  type ModelPresence,
  type ModelRequirement,
} from '../model-downloads.js'
import {
  decodeModelLicenseDecision,
  decodeModelLicenseSettings,
  type ModelLicenseDecision,
  type ModelLicenseSettings,
} from '../model-licenses.js'
import {
  decodeModelProviderPoll,
  decodeModelProviderSignIn,
  decodeModelProviderStatus,
  type ModelProviderPoll,
  type ModelProviderSignIn,
  type ModelProviderStatus,
} from '../model-provider.js'
import {
  decodeModelFolderInspection,
  decodeModelLocationChildren,
  decodeModelSettingsState,
  record,
  type ModelFolderInspection,
  type ModelLocationChildren,
  type ModelSettings,
  type ModelSettingsState,
} from '../dinkster-wire.js'
import {
  callRoute,
  type RouteMethods,
  type RouteTransport,
} from '../http-endpoint.js'
import { requestWithDeadline } from '../request-deadline.js'
import { RequestFailure } from '../request-failure.js'

export interface ModelsContext extends RouteTransport {
  readonly project: string | undefined
  invalidateMountSettings(): void
}

const downloadTimeout =
  'Model download request timed out. Reconnect to inspect the existing job before retrying.'
const providerTimeout =
  'Hugging Face request timed out. Check sign-in status before retrying.'

/** Model authority and transfers belong to this engine and the selected project. */
export class ModelsRoutes implements RouteMethods<'models'> {
  constructor(private readonly context: () => ModelsContext) {}

  private json(
    request: (signal: AbortSignal) => Promise<Response>,
    message?: string,
    signal?: AbortSignal,
  ): Promise<unknown> {
    return requestWithDeadline(
      async (deadline) => (await request(deadline)).json(),
      message,
      signal,
    )
  }

  async modelPresence(
    models: readonly ModelRequirement[],
    signal?: AbortSignal,
  ): Promise<readonly ModelPresence[]> {
    const ctx = this.context()
    const rows: ModelPresence[] = []
    for (let offset = 0; offset < models.length; offset += 256) {
      const batch = models.slice(offset, offset + 256)
      const res = await callRoute(ctx, 'models', 'modelPresence', {
        body: {
          models: batch,
          project: ctx.project ?? 'default',
          scope: 'local',
        },
        cache: 'no-store',
        ...(signal === undefined ? {} : { signal }),
      })
      rows.push(...decodeModelPresence(await res.json(), batch))
    }
    return rows
  }

  async planDownload(
    requirement: ModelDownloadRequirement,
    signal?: AbortSignal,
    source?: string,
    location?: string,
  ): Promise<ModelDownloadPlan> {
    const ctx = this.context()
    let raw: unknown
    try {
      raw = await this.json(
        (deadline) =>
          callRoute(ctx, 'models', 'planDownload', {
            query: { scope: 'local' },
            body: {
              name: requirement.name,
              kind: requirement.kind,
              project: ctx.project ?? 'default',
              scope: 'local',
              ...(requirement.asset === undefined
                ? {}
                : { asset: requirement.asset }),
              ...(source === undefined ? {} : { source }),
              ...(location === undefined ? {} : { location }),
            },
            signal: deadline,
            cache: 'no-store',
          }),
        downloadTimeout,
        signal,
      )
    } catch (error) {
      if (
        !(error instanceof RequestFailure) ||
        error.status !== 409 ||
        !record(error.body) ||
        ![
          'credential-required',
          'provider-grant-required',
          'civitai-access-required',
          'model-hidden',
        ].includes(String(error.body['error']))
      )
        throw error
      raw = {
        ...error.body,
        status: error.body['error'],
        ...(source === undefined ? {} : { source }),
      }
    }
    return decodeModelDownloadPlan(raw)
  }

  async startDownload(
    planId: string,
    signal?: AbortSignal,
  ): Promise<ModelDownloadJob> {
    const ctx = this.context()
    try {
      return decodeModelDownloadJob(
        await this.json(
          (deadline) =>
            callRoute(ctx, 'models', 'startDownload', {
              query: { scope: 'local' },
              body: { planId, consent: true },
              signal: deadline,
              cache: 'no-store',
            }),
          downloadTimeout,
          signal,
        ),
      )
    } catch (error) {
      if (
        error instanceof RequestFailure &&
        error.status === 409 &&
        record(error.body) &&
        error.body['error'] === 'model-download-busy'
      )
        throw new ModelDownloadBusyError()
      throw error
    }
  }

  async downloads(signal?: AbortSignal): Promise<{
    readonly instance: string
    readonly jobs: readonly ModelDownloadJob[]
  }> {
    const ctx = this.context()
    return decodeModelDownloadJobs(
      await this.json(
        (deadline) =>
          callRoute(ctx, 'models', 'downloads', {
            query: { scope: 'local' },
            signal: deadline,
            cache: 'no-store',
          }),
        downloadTimeout,
        signal,
      ),
    )
  }

  async downloadJob(
    jobId: string,
    signal?: AbortSignal,
  ): Promise<ModelDownloadJob | undefined> {
    const ctx = this.context()
    return requestWithDeadline(
      async (deadline) => {
        const res = await callRoute(ctx, 'models', 'downloadJob', {
          params: { jobId },
          query: { scope: 'local' },
          signal: deadline,
          cache: 'no-store',
          expectedStatuses: [404],
        })
        return res.status === 404
          ? undefined
          : decodeModelDownloadJob(await res.json())
      },
      downloadTimeout,
      signal,
    )
  }

  async cancelDownload(
    jobId: string,
    signal?: AbortSignal,
  ): Promise<ModelDownloadJob> {
    const ctx = this.context()
    return decodeModelDownloadJob(
      await this.json(
        (deadline) =>
          callRoute(ctx, 'models', 'cancelDownload', {
            params: { jobId },
            query: { scope: 'local' },
            signal: deadline,
            cache: 'no-store',
          }),
        downloadTimeout,
        signal,
      ),
    )
  }

  async providerCredentials(
    signal?: AbortSignal,
  ): Promise<ModelProviderStatus> {
    const ctx = this.context()
    return decodeModelProviderStatus(
      await this.json(
        (deadline) =>
          callRoute(ctx, 'models', 'providerCredentials', {
            query: { scope: 'local' },
            signal: deadline,
            cache: 'no-store',
            redirect: 'error',
            errorDetail: false,
          }),
        providerTimeout,
        signal,
      ),
    )
  }

  async saveProviderCredentials(
    token: string,
    signal?: AbortSignal,
  ): Promise<ModelProviderStatus> {
    const ctx = this.context()
    return decodeModelProviderStatus(
      await this.json(
        (deadline) =>
          callRoute(ctx, 'models', 'saveProviderCredentials', {
            query: { scope: 'local' },
            body: { token },
            signal: deadline,
            cache: 'no-store',
            redirect: 'error',
            errorDetail: false,
          }),
        providerTimeout,
        signal,
      ),
    )
  }

  async clearProviderCredentials(
    signal?: AbortSignal,
  ): Promise<ModelProviderStatus> {
    const ctx = this.context()
    return decodeModelProviderStatus(
      await this.json(
        (deadline) =>
          callRoute(ctx, 'models', 'clearProviderCredentials', {
            query: { scope: 'local' },
            signal: deadline,
            cache: 'no-store',
            redirect: 'error',
            errorDetail: false,
          }),
        providerTimeout,
        signal,
      ),
    )
  }

  async startProviderSignIn(
    method: 'pkce' | 'device',
    signal?: AbortSignal,
  ): Promise<ModelProviderSignIn> {
    const ctx = this.context()
    return decodeModelProviderSignIn(
      await this.json(
        (deadline) =>
          callRoute(ctx, 'models', 'startProviderSignIn', {
            query: { scope: 'local' },
            body: { method },
            signal: deadline,
            cache: 'no-store',
            redirect: 'error',
            errorDetail: false,
          }),
        providerTimeout,
        signal,
      ),
    )
  }

  async pollProviderSignIn(
    flowId: string,
    signal?: AbortSignal,
  ): Promise<ModelProviderPoll> {
    const ctx = this.context()
    return decodeModelProviderPoll(
      await this.json(
        (deadline) =>
          callRoute(ctx, 'models', 'pollProviderSignIn', {
            params: { flowId },
            query: { scope: 'local' },
            signal: deadline,
            cache: 'no-store',
            redirect: 'error',
            errorDetail: false,
          }),
        providerTimeout,
        signal,
      ),
    )
  }

  async cancelProviderSignIn(flowId: string): Promise<ModelProviderPoll> {
    const ctx = this.context()
    return decodeModelProviderPoll(
      await this.json(
        (signal) =>
          callRoute(ctx, 'models', 'cancelProviderSignIn', {
            params: { flowId },
            query: { scope: 'local' },
            signal,
            cache: 'no-store',
            redirect: 'error',
            errorDetail: false,
          }),
        providerTimeout,
      ),
    )
  }

  async licenses(): Promise<ModelLicenseSettings> {
    const ctx = this.context()
    return decodeModelLicenseSettings(
      await this.json((signal) =>
        callRoute(ctx, 'models', 'licenses', {
          query: { scope: 'local' },
          signal,
          cache: 'no-store',
        }),
      ),
    )
  }

  async saveLicenses(
    settings: ModelLicenseSettings,
  ): Promise<ModelLicenseSettings> {
    const ctx = this.context()
    return decodeModelLicenseSettings(
      await this.json((signal) =>
        callRoute(ctx, 'models', 'saveLicenses', {
          query: { scope: 'local' },
          body: { rules: settings.rules, revision: settings.revision },
          signal,
          cache: 'no-store',
        }),
      ),
    )
  }

  async reviewLicenses(
    models: readonly ModelRequirement[],
  ): Promise<readonly ModelLicenseDecision[]> {
    const ctx = this.context()
    const raw = await this.json((signal) =>
      callRoute(ctx, 'models', 'reviewLicenses', {
        query: { scope: 'local' },
        body: { models, project: ctx.project ?? 'default', scope: 'local' },
        signal,
        cache: 'no-store',
      }),
    )
    if (!record(raw) || !Array.isArray(raw['models']))
      throw new Error('Malformed model license review')
    return raw['models'].map(decodeModelLicenseDecision)
  }

  async locationChildren(
    location: string,
    revision: string,
    signal?: AbortSignal,
  ): Promise<ModelLocationChildren> {
    const ctx = this.context()
    return requestWithDeadline(
      async (deadline) => {
        const res = await callRoute(ctx, 'models', 'locationChildren', {
          params: { location },
          query: { project: ctx.project ?? 'default', revision },
          signal: deadline,
          cache: 'no-store',
          redirect: 'error',
        })
        return decodeModelLocationChildren(await res.json(), location, revision)
      },
      'Model folder discovery timed out. Refresh before trying again.',
      signal,
    )
  }

  async inspectLocation(
    path: string,
    signal?: AbortSignal,
  ): Promise<ModelFolderInspection> {
    const ctx = this.context()
    return decodeModelFolderInspection(
      await this.json(
        (deadline) =>
          callRoute(ctx, 'models', 'inspectLocation', {
            body: { path },
            signal: deadline,
            cache: 'no-store',
            redirect: 'error',
          }),
        'Reading the folder timed out.',
        signal,
      ),
    )
  }

  settings(signal: AbortSignal, ifNoneMatch?: string): Promise<Response> {
    const ctx = this.context()
    return callRoute(ctx, 'models', 'settings', {
      query: { project: ctx.project ?? 'default' },
      signal,
      cache: 'no-store',
      ...(ifNoneMatch === undefined
        ? {}
        : {
            headers: { 'If-None-Match': ifNoneMatch },
            expectedStatuses: [304],
          }),
    })
  }

  async saveSettings(
    settings: ModelSettings,
    revision: string,
  ): Promise<ModelSettingsState> {
    const ctx = this.context()
    const res = await callRoute(ctx, 'models', 'saveSettings', {
      query: { project: ctx.project ?? 'default' },
      body: { settings, revision },
    })
    ctx.invalidateMountSettings()
    return decodeModelSettingsState(await res.json())
  }

  async projectLocation(
    location: string,
    enabled: boolean,
  ): Promise<ModelSettingsState> {
    const ctx = this.context()
    const res = await callRoute(ctx, 'models', 'projectLocation', {
      params: { location, project: ctx.project ?? 'default' },
      body: { enabled },
    })
    ctx.invalidateMountSettings()
    return decodeModelSettingsState(await res.json())
  }

  async hideModel(
    asset: Readonly<Record<string, unknown>>,
    kind: string,
  ): Promise<ModelSettingsState> {
    const ctx = this.context()
    const raw = await this.json((signal) =>
      callRoute(ctx, 'models', 'hideModel', {
        params: { project: ctx.project ?? 'default' },
        body: { asset, kind },
        signal,
        cache: 'no-store',
        redirect: 'error',
      }),
    )
    ctx.invalidateMountSettings()
    return decodeModelSettingsState(raw)
  }

  async unhideModel(identity: string): Promise<ModelSettingsState> {
    const ctx = this.context()
    const raw = await this.json((signal) =>
      callRoute(ctx, 'models', 'unhideModel', {
        params: { project: ctx.project ?? 'default' },
        query: { identity },
        signal,
        cache: 'no-store',
        redirect: 'error',
      }),
    )
    ctx.invalidateMountSettings()
    return decodeModelSettingsState(raw)
  }
}
