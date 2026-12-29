import { RequestFailure, type DinksterConnection, type ExecutionStore, type PairRun } from '@dinkster/client'
import { executionKey } from '@dinkster/core'
import { AppFailureError } from './request-failure.js'

const opaque = (value: unknown): value is string => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value)

// The engine's requester cookie is shared across jobs in this window.
let active: Window | undefined

export function runApproval(
  connection: DinksterConnection,
  store: ExecutionStore,
  lease: AbortSignal,
  current: () => boolean,
  problem: () => void,
  changed: () => void,
): PairRun {
  // Asset acquisition retries keep the original job and requester proof.
  let proof: string | undefined
  return async (origin, ref, principal, send, cancelPending) => {
    const unavailable = new AppFailureError({ key: 'runApproval.unavailable', retryable: true })
    if (active) {
      active.focus()
      throw new AppFailureError({ key: 'runApproval.pending', retryable: false })
    }
    if (!current() || lease.aborted || principal.aborted ||
        window.top !== window || location.hostname !== 'localhost' ||
        new URL(connection.baseUrl, location.href).origin !== location.origin ||
        !/^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}$/.test(origin) || new URL(origin).origin !== origin) throw unavailable
    const popup = window.open('about:blank', '_blank')
    if (!popup) throw new AppFailureError({ key: 'runApproval.blocked', retryable: true })
    active = popup
    const api = connection.api.execution
    const live = () => active === popup && !popup.closed && !principal.aborted && current()
    let posted = false
    let timer: number | undefined
    const stop = (cancel: boolean) => {
      if (active !== popup) return
      active = undefined
      window.clearInterval(timer)
      window.removeEventListener('message', receive)
      window.removeEventListener('pagehide', abandon)
      popup.close()
      if (cancel && posted && proof && !principal.aborted) void cancelPending(proof).catch(problem)
    }
    // The tab header selects conditional cancellation. Only the issuer can
    // distinguish an abandoned review from an approval still awaiting ACK.
    const abandon = () => stop(true)
    let ticket: string | undefined
    let phase: 'ready' | 'challenge' | 'confirming' | 'review' = 'ready'
    const finished = () => {
      const status = store.executions.get().get(executionKey(ref))?.status
      return status !== undefined && status !== 'queued' && status !== 'running'
    }
    const receive = async (event: MessageEvent) => {
      if (event.source !== popup || event.origin !== origin || !live()) return
      if (phase === 'review' && event.data?.type === 'dinkster-run-changed' && !finished()) {
        abandon()
        changed()
      } else if (phase === 'ready' && event.data?.type === 'dinkster-ready') {
        phase = 'challenge'
        popup.postMessage({ type: 'dinkster-pair', ticket }, origin)
      } else if (phase === 'challenge' && event.data?.type === 'dinkster-challenge' &&
                 opaque(event.data.challenge) && proof) {
        phase = 'confirming'
        try {
          const confirmation = await api.confirmRun(proof, event.data.challenge)
          if (!live() || confirmation.status !== 200) throw unavailable
          phase = 'review'
          popup.postMessage({ type: 'dinkster-confirmed' }, origin)
        } catch {
          if (active === popup) { abandon(); problem() }
        }
      }
    }
    try {
      if (!proof) {
        const response = await api.runBrowser()
        const body = await response.json()
        if (response.status !== 200 || !opaque(body?.tab)) throw unavailable
        proof = body.tab
      }
      if (!live() || lease.aborted || !proof) throw unavailable
      posted = true
      const response = await send(proof)
      const consent = (await response.clone().json()).runConsent
      if (!live() || response.status !== 202 || consent?.identityOrigin !== origin || !opaque(consent.ticket))
        throw unavailable
      ticket = consent.ticket
      window.addEventListener('message', receive)
      window.addEventListener('pagehide', abandon)
      const started = performance.now()
      timer = window.setInterval(() => {
        if (finished()) stop(false)
        else if (!live() || performance.now() - started > (phase === 'review' ? 900_000 : 30_000)) abandon()
      }, 250)
      popup.location.replace(`${origin}/account/run`)
      return response
    } catch (error) {
      stop(!(error instanceof RequestFailure && error.status !== undefined))
      throw error
    }
  }
}
