import {
  decodeRuntimeSettingsError,
  RuntimeSettingsError,
  type RuntimeSettings,
  type RuntimeSettingSection,
} from '../dinkster-wire.js'
import {
  callRoute,
  type RouteMethods,
  type RouteTransport,
} from '../http-endpoint.js'
import { RequestFailure } from '../request-failure.js'

function settingsFailure(cause: unknown): never {
  if (cause instanceof RequestFailure && cause.status !== undefined) {
    const body = decodeRuntimeSettingsError(cause.status, cause.body)
    if (body !== undefined) throw new RuntimeSettingsError(cause.status, body)
  }
  throw cause
}

/** Discovered runtime controls; the engine owns validation and category grants. */
export class RuntimeSettingsRoutes implements RouteMethods<'runtimeSettings'> {
  constructor(private readonly transport: RouteTransport) {}

  async settings(): Promise<RuntimeSettings> {
    const res = await callRoute(
      this.transport,
      'runtimeSettings',
      'settings',
      {},
    ).catch(settingsFailure)
    return (await res.json()) as RuntimeSettings
  }

  async update(
    category: string,
    value: unknown,
  ): Promise<RuntimeSettingSection> {
    const res = await callRoute(this.transport, 'runtimeSettings', 'update', {
      params: { category },
      body: value,
    }).catch(settingsFailure)
    return (await res.json()) as RuntimeSettingSection
  }

  async clear(
    category: string,
    field?: string,
  ): Promise<RuntimeSettingSection> {
    const res = await callRoute(this.transport, 'runtimeSettings', 'clear', {
      params: { category },
      ...(field === undefined ? {} : { query: { field } }),
    }).catch(settingsFailure)
    return (await res.json()) as RuntimeSettingSection
  }
}
