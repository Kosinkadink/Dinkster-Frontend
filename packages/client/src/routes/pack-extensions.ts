import type { CallAnswer, CallRequest, PackJsonObject } from '@dinkster/core'
import {
  callRoute,
  routeUrl,
  type RouteMethods,
  type RouteTransport,
} from '../http-endpoint.js'
import { argToWire, readPackFunction } from '../pack-functions.js'

export function extensionModuleUrl(
  baseUrl: string,
  packId: string,
  digest: string,
  entryId: string,
): string {
  return routeUrl(baseUrl, 'packExtensions', 'frontendModule', {
    params: { pack_id: packId, digest, entry_id: entryId },
  })
}

/** Snapshot-selected pack surfaces retain their own codecs and response streams. */
export class PackExtensionsRoutes implements RouteMethods<'packExtensions'> {
  constructor(private readonly transport: RouteTransport) {}

  lookup(
    body: string,
    headers: Readonly<Record<string, string>>,
    signal: AbortSignal,
  ): Promise<Response> {
    return callRoute(this.transport, 'packExtensions', 'lookup', {
      rawBody: body,
      headers: { ...headers, 'Content-Type': 'application/json' },
      signal,
      redirect: 'error',
      ignoreFailure: true,
    })
  }

  async callFunction(
    request: CallRequest,
    progress: (fraction: number, text: string) => void,
    signal: AbortSignal,
  ): Promise<CallAnswer> {
    const response = await callRoute(
      this.transport,
      'packExtensions',
      'callFunction',
      {
        body: {
          nodeType: request.nodeType,
          function: request.function,
          args: request.args.map(argToWire),
          ...(request.download !== undefined
            ? { download: request.download }
            : { writes: request.writes ?? [] }),
        },
        signal,
        redirect: 'error',
        ignoreFailure: true,
      },
    )
    return readPackFunction(response, progress)
  }

  getRoute(
    packId: string,
    routeId: string,
    snapshot: string,
    signal: AbortSignal,
  ): Promise<Response> {
    return callRoute(this.transport, 'packExtensions', 'getRoute', {
      params: { pack_id: packId, route_id: routeId },
      headers: { 'If-Match': snapshot },
      signal,
      redirect: 'error',
    })
  }

  postRoute(
    packId: string,
    routeId: string,
    snapshot: string,
    body: PackJsonObject,
    signal: AbortSignal,
  ): Promise<Response> {
    return callRoute(this.transport, 'packExtensions', 'postRoute', {
      params: { pack_id: packId, route_id: routeId },
      headers: { 'If-Match': snapshot },
      body,
      signal,
      redirect: 'error',
    })
  }

  frontendModule(
    packId: string,
    digest: string,
    entryId: string,
    signal: AbortSignal,
  ): Promise<Response> {
    return callRoute(this.transport, 'packExtensions', 'frontendModule', {
      params: { pack_id: packId, digest, entry_id: entryId },
      signal,
      redirect: 'error',
    })
  }
}
