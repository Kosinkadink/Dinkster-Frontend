import { createSignal, type ReadonlySignal } from '@dinkster/core'
import type { FetchLike } from './connection-contract.js'

const SMALL_UPLOAD_BYPASS_BYTES = 1024 * 1024

function isLoopbackHost(hostname: string): boolean {
  const host = hostname.toLowerCase()
  return (
    host === 'localhost' ||
    host === '127.0.0.1' ||
    host === '[::1]' ||
    host === '::1' ||
    host.endsWith('.localhost')
  )
}

function isIpLiteralHost(hostname: string): boolean {
  if (hostname.startsWith('[') && hostname.endsWith(']')) return true
  if (hostname.includes(':')) return true
  return /^\d{1,3}(?:\.\d{1,3}){3}$/.test(hostname)
}

/**
 * True when local loopback upload proof can legitimately apply to `baseUrl`.
 * Non-loopback IP literals (e.g. LAN `192.168.x.x` or Tailscale `100.x.x.x`)
 * and local loopback UIs pointing at a different remote hostname never live on
 * `127.0.0.1`, so skipping loopback `/prove` avoids dead local-port probes.
 */
export function canProveLocalUploadForBaseUrl(baseUrl: string, currentOrigin?: string): boolean {
  try {
    const resolved =
      baseUrl === '' && currentOrigin !== undefined
        ? new URL(currentOrigin)
        : new URL(baseUrl, currentOrigin ?? 'http://127.0.0.1')
    if (isLoopbackHost(resolved.hostname)) return true
    if (isIpLiteralHost(resolved.hostname)) return false
    if (currentOrigin !== undefined) {
      const originHost = new URL(currentOrigin).hostname
      if (isLoopbackHost(originHost)) return false
    }
    return true
  } catch {
    return false
  }
}

export class LocalUploadCapabilityController {
  supported = false
  private refused = false
  private wasConnected = false
  private session: string | undefined
  private capability: { readonly value: string; readonly expires: number } | undefined
  private attempt: Promise<void> | undefined
  private requests = new AbortController()
  private timer: ReturnType<typeof setTimeout> | undefined
  private readonly policyChanges = createSignal(0)
  readonly policyGeneration: ReadonlySignal<number> = this.policyChanges

  constructor(
    private readonly baseUrl: string,
    private readonly fetchFn: FetchLike,
    private readonly principalSignal: () => AbortSignal,
  ) {}

  get hasCapability(): boolean {
    return this.capability !== undefined
  }

  clearCapability(): void {
    this.capability = undefined
  }

  onConnected(): void {
    this.wasConnected = true
  }

  onDisconnected(): void {
    this.wasConnected = false
    this.cancel()
  }

  onPrincipalChanged(): void {
    this.cancel()
    this.session = undefined
  }

  headers(): Record<string, string> {
    const capability = this.capability
    return capability !== undefined &&
      capability.expires > Date.now() &&
      this.session !== undefined
      ? {
          'X-Dinkster-Upload-Session': this.session,
          'X-Dinkster-Local-Upload': capability.value,
          'X-Dinkster-Upload-Origin': window.location.origin,
        }
      : {}
  }

  cancel(): void {
    this.requests.abort()
    this.requests = new AbortController()
    this.attempt = undefined
    clearTimeout(this.timer)
    this.capability = undefined
    this.refused = false
  }

  async ensureForUpload(bytes: Blob | ArrayBuffer | Uint8Array | string): Promise<void> {
    if (!this.supported) return
    const estimatedBytes =
      typeof bytes === 'string'
        ? bytes.length * 3
        : bytes instanceof Blob
          ? bytes.size
          : bytes.byteLength
    if (estimatedBytes > SMALL_UPLOAD_BYPASS_BYTES) {
      await this.prove()
    }
  }

  async prove(): Promise<void> {
    if (
      !this.supported ||
      this.refused ||
      typeof window === 'undefined' ||
      window.top !== window.self ||
      !canProveLocalUploadForBaseUrl(this.baseUrl, window.location?.origin) ||
      (this.capability?.expires ?? 0) > Date.now() + 30000
    ) {
      return
    }
    if (this.attempt) return this.attempt
    const principal = this.principalSignal()
    const lifetime = this.requests.signal
    this.capability = undefined
    this.attempt = (async () => {
      try {
        this.session ??= Array.from(crypto.getRandomValues(new Uint8Array(32)), (byte) =>
          byte.toString(16).padStart(2, '0'),
        ).join('')
        const headers = {
          'Content-Type': 'application/json',
          'X-Dinkster-Upload-Session': this.session,
          'X-Dinkster-Upload-Origin': window.location.origin,
        }
        const signal = AbortSignal.any([principal, lifetime, AbortSignal.timeout(3000)])
        const response = await this.fetchFn(`${this.baseUrl}/api/assets/local-upload-challenge`, {
          method: 'POST',
          headers,
          body: JSON.stringify({ origin: window.location.origin }),
          signal,
          expectedStatuses: [400, 403],
        })
        if (response.status === 400 || response.status === 403) {
          if (!lifetime.aborted) this.refused = true
          return
        }
        if (!response.ok) return
        const challenge = (await response.json()) as { challenge?: unknown; port?: unknown }
        if (
          typeof challenge.challenge !== 'string' ||
          typeof challenge.port !== 'number' ||
          !Number.isInteger(challenge.port) ||
          challenge.port < 1 ||
          challenge.port > 65535
        ) {
          return
        }
        // This request must bypass every engine/frontend proxy and credential wrapper.
        let proofResponse: Response
        try {
          proofResponse = await fetch(`http://127.0.0.1:${challenge.port}/prove`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ challenge: challenge.challenge }),
            credentials: 'omit',
            redirect: 'error',
            cache: 'no-store',
            mode: 'cors',
            signal,
          })
        } catch (error) {
          if (!lifetime.aborted && !principal.aborted) this.refused = true
          throw error
        }
        if (!proofResponse.ok) {
          if (!lifetime.aborted && !principal.aborted) this.refused = true
          return
        }
        const proof = (await proofResponse.json()) as { proof?: unknown }
        if (typeof proof.proof !== 'string') return
        const redemption = await this.fetchFn(`${this.baseUrl}/api/assets/local-upload-redeem`, {
          method: 'POST',
          headers,
          body: JSON.stringify({ challenge: challenge.challenge, proof: proof.proof }),
          signal,
        })
        if (!redemption.ok) return
        const lease = (await redemption.json()) as { capability?: unknown; expiresIn?: unknown }
        if (
          typeof lease.capability !== 'string' ||
          typeof lease.expiresIn !== 'number' ||
          !Number.isFinite(lease.expiresIn) ||
          lease.expiresIn <= 0 ||
          lease.expiresIn > 300
        ) {
          return
        }
        signal.throwIfAborted()
        this.capability = {
          value: lease.capability,
          expires: Date.now() + lease.expiresIn * 1000,
        }
        clearTimeout(this.timer)
        this.timer = setTimeout(
          () => {
            void this.prove().then(() => {
              if (this.capability === undefined && !lifetime.aborted) {
                this.policyChanges.update((value) => value + 1)
              }
            })
          },
          Math.max(1, lease.expiresIn - 30) * 1000,
        )
      } catch {
        // Browser network restrictions, an absent listener or stale proof keep ordinary caps.
        if (!lifetime.aborted) this.capability = undefined
      }
    })().finally(() => {
      if (!lifetime.aborted) this.attempt = undefined
    })
    return this.attempt
  }
}
