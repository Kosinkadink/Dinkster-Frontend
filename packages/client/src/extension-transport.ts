/**
 * Same-origin HTTP transport for authorized frontend extension modules and
 * snapshot-guarded pack routes (`/api/extensions/{pack}/routes/{route}`).
 */
import type { FetchLike } from './connection-contract.js'
import { fetchRequest, requestFetch } from './request-failure.js'

function resolveTransport(fetchFn: FetchLike | undefined): FetchLike {
  return fetchFn === undefined ? fetchRequest : requestFetch(fetchFn)
}

export async function verifyImmutableExtensionModule(
  moduleId: string,
  urlHref: string,
  expectedDigest: string,
  signal: AbortSignal,
  fetchFn?: FetchLike,
): Promise<void> {
  const transport = resolveTransport(fetchFn)
  const response = await transport(urlHref, {
    signal,
    redirect: 'error',
    credentials: 'same-origin',
  })
  if (
    !response.ok ||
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
  readonly routeId: string
  readonly urlHref: string
  readonly method: 'GET' | 'POST'
  readonly snapshotDigest: string
  readonly body?: unknown
  readonly signal: AbortSignal
  readonly fetchFn?: FetchLike | undefined
}): Promise<string> {
  const transport = resolveTransport(options.fetchFn)
  const response = await transport(options.urlHref, {
    method: options.method,
    signal: options.signal,
    redirect: 'error',
    credentials: 'same-origin',
    headers: {
      'If-Match': options.snapshotDigest,
      ...(options.method === 'POST' ? { 'Content-Type': 'application/json' } : {}),
    },
    ...(options.method === 'POST' ? { body: JSON.stringify(options.body ?? {}) } : {}),
  })
  if (
    !response.ok ||
    response.headers.get('X-Dinkster-Extension-Snapshot') !== options.snapshotDigest ||
    !/^application\/json(?:;|$)/i.test(response.headers.get('Content-Type') ?? '')
  ) {
    throw new Error(`route '${options.routeId}' returned an unpaired response`)
  }
  return response.text()
}
