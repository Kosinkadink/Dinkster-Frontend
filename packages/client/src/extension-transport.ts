/**
 * Same-origin HTTP transport for authorized frontend extension modules and
 * snapshot-guarded pack routes (`/api/extensions/{pack}/routes/{route}`).
 */
import type { FetchLike } from './connection-contract.js'
import type { PackJsonObject } from '@dinkster/core'
import { fetchRequest, requestFetch } from './request-failure.js'
import { PackExtensionsRoutes } from './routes/pack-extensions.js'

function resolveTransport(fetchFn: FetchLike | undefined): FetchLike {
  return fetchFn === undefined ? fetchRequest : requestFetch(fetchFn)
}

export async function verifyImmutableExtensionModule(
  moduleId: string,
  baseUrl: string,
  packId: string,
  expectedDigest: string,
  signal: AbortSignal,
  fetchFn?: FetchLike,
): Promise<void> {
  const routes = new PackExtensionsRoutes({ baseUrl, fetchFn: resolveTransport(fetchFn) })
  const response = await routes.frontendModule(packId, expectedDigest, moduleId, signal)
  if (
    !/^(?:text|application)\/javascript(?:;|$)/i.test(response.headers.get('content-type') ?? '') ||
    !response.headers
      .get('cache-control')
      ?.split(',')
      .some((part) => part.trim() === 'immutable')
  ) {
    throw new Error(`extension module '${moduleId}' is not an immutable JavaScript asset`)
  }
  const bytes = await response.arrayBuffer()
  const hash = await crypto.subtle.digest('SHA-256', bytes)
  const digest = `sha256:${Array.from(new Uint8Array(hash), (byte) => byte.toString(16).padStart(2, '0')).join('')}`
  if (digest !== expectedDigest) {
    throw new Error(`extension module '${moduleId}' digest mismatch`)
  }
}

export async function fetchExtensionRouteText(options: {
  readonly packId: string
  readonly routeId: string
  readonly baseUrl: string
  readonly method: 'GET' | 'POST'
  readonly snapshotDigest: string
  readonly body?: PackJsonObject
  readonly signal: AbortSignal
  readonly fetchFn?: FetchLike | undefined
}): Promise<string> {
  const routes = new PackExtensionsRoutes({ baseUrl: options.baseUrl, fetchFn: resolveTransport(options.fetchFn) })
  const response = await (options.method === 'POST'
    ? routes.postRoute(options.packId, options.routeId, options.snapshotDigest, options.body ?? {}, options.signal)
    : routes.getRoute(options.packId, options.routeId, options.snapshotDigest, options.signal))
  if (
    response.headers.get('X-Dinkster-Extension-Snapshot') !== options.snapshotDigest ||
    !/^application\/json(?:;|$)/i.test(response.headers.get('Content-Type') ?? '')
  ) {
    throw new Error(`route '${options.routeId}' returned an unpaired response`)
  }
  return response.text()
}
