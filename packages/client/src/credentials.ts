import type { FetchLike } from './connection-contract.js'

/** A file command never follows a redirect, even on an unauthenticated engine. */
export const workflowTransport: FetchLike = (url, init) => {
  const timeout = AbortSignal.timeout(120_000)
  const signal = init?.signal ? AbortSignal.any([init.signal, timeout]) : timeout
  return fetch(url, { ...init, redirect: 'error', signal })
}

export interface CollabCredentials {
  readonly token?: string | undefined
  readonly actorKind?: 'human' | 'agent' | undefined
}

/** Credentials belong to one server, never to a redirected origin. */
export function credentialFetch(credentials: CollabCredentials, fetchFn: FetchLike = fetch): FetchLike {
  return (url, init) => {
    const headers = new Headers(init?.headers)
    if (credentials.token !== undefined) headers.set('Authorization', `Bearer ${credentials.token}`)
    if (credentials.actorKind !== undefined) headers.set('X-Dinkster-Actor-Kind', credentials.actorKind)
    return fetchFn(url, { ...init, headers, redirect: 'error' })
  }
}

export interface Delegation {
  readonly id: string
  readonly displayName: string
  readonly scope: string
  readonly sessionId: string | null
  readonly expiresAt?: number
  readonly kind: 'agent'
}

export interface MintDelegation {
  readonly scope: string
  readonly displayName: string
  readonly sessionId?: string
  readonly expiresInSeconds?: number
}
