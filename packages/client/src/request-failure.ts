import type { FetchLike } from './connection-contract.js'

export class RequestFailure extends Error {
  constructor(
    readonly method: string,
    readonly path: string,
    readonly status?: number,
    readonly serverMessage?: string,
    options?: ErrorOptions,
    readonly code?: string,
    readonly body?: unknown,
  ) {
    super(
      `${method} ${path} failed${status === undefined ? ': no answer' : `: ${status}`}`,
      options,
    )
    this.name = 'RequestFailure'
  }
}

export interface RequestOutcome {
  readonly method: string
  readonly path: string
  readonly ok: boolean
  readonly status?: number | undefined
  readonly code?: string | undefined
  readonly serverMessage?: string | undefined
}

const failures = new WeakMap<Response, RequestFailure>()
const listeners = new Set<(failure: RequestFailure) => void>()
const outcomeListeners = new Set<(outcome: RequestOutcome) => void>()
const observedFetches = new WeakSet<FetchLike>()
const history: RequestFailure[] = []

export function subscribeRequestFailures(
  listener: (failure: RequestFailure) => void,
  replay = false,
): () => void {
  if (replay) for (const failure of history) listener(failure)
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export function subscribeRequestOutcomes(
  listener: (outcome: RequestOutcome) => void,
): () => void {
  outcomeListeners.add(listener)
  return () => {
    outcomeListeners.delete(listener)
  }
}

function reportOutcome(outcome: RequestOutcome): void {
  for (const listener of outcomeListeners) listener(outcome)
}

function report(failure: RequestFailure, retainDetail = false): void {
  history.push(
    new RequestFailure(
      failure.method,
      failure.path,
      failure.status,
      retainDetail ? failure.serverMessage : undefined,
      undefined,
      retainDetail ? failure.code : undefined,
    ),
  )
  if (history.length > 500) history.shift()
  for (const listener of listeners) listener(failure)
}

/** Observe failures without changing status-dependent recovery or consuming the response. */
export function requestFetch(fetchFn: FetchLike): FetchLike {
  if (observedFetches.has(fetchFn)) return fetchFn
  const observed: FetchLike = (url, init) => {
    const method = init?.method ?? 'GET'
    const path = new URL(url, 'http://dinkster.invalid').pathname
    let timeoutReported = false
    const onAbort = () => {
      if (init?.signal?.reason?.name === 'TimeoutError') {
        timeoutReported = true
        report(
          new RequestFailure(method, path, undefined, undefined, {
            cause: init.signal.reason,
          }),
        )
        reportOutcome({ method, path, ok: false })
      }
    }
    init?.signal?.addEventListener('abort', onAbort, { once: true })
    let pending: Promise<Response>
    try {
      pending = fetchFn(url, init)
    } catch (cause) {
      init?.signal?.removeEventListener('abort', onAbort)
      if (init?.signal?.aborted && init.signal.reason?.name === 'AbortError')
        return Promise.reject(cause)
      const failure = new RequestFailure(method, path, undefined, undefined, {
        cause,
      })
      if (!timeoutReported) {
        report(failure)
        reportOutcome({ method, path, ok: false })
      }
      return Promise.reject(failure)
    }
    return pending.then(
      (response) => {
        init?.signal?.removeEventListener('abort', onAbort)
        if (
          !response.ok &&
          response.status !== 304 &&
          !init?.expectedStatuses?.includes(response.status)
        ) {
          const failure = new RequestFailure(method, path, response.status)
          failures.set(response, failure)
          report(failure)
        } else if (response.ok) {
          reportOutcome({ method, path, ok: true, status: response.status })
        }
        return response
      },
      (cause: unknown) => {
        init?.signal?.removeEventListener('abort', onAbort)
        if (init?.signal?.aborted && init.signal.reason?.name === 'AbortError')
          throw cause
        const failure = new RequestFailure(method, path, undefined, undefined, {
          cause,
        })
        if (!timeoutReported) {
          report(failure)
          reportOutcome({ method, path, ok: false })
        }
        throw failure
      },
    )
  }
  observedFetches.add(observed)
  return observed
}

// Underlying browser transport wrapped once by the shared engine and Home request helper.
export const fetchRequest: FetchLike = requestFetch((url, init) =>
  fetch(url, init),
)

/**
 * Read a failed response's detail. `'envelope'` reads the engine's declared
 * error shape, `{error: code, message}`; `'error'` falls back to a string
 * `error` as the message for bodies without `message`.
 */
export async function requestFailure(
  response: Response,
  readMessage: boolean | 'error' | 'envelope' = true,
  options?: { readonly logDetail?: boolean },
): Promise<RequestFailure> {
  const detail = failures.get(response)
  const method = detail?.method ?? 'GET'
  const path =
    detail?.path ??
    new URL(response.url || '/', 'http://dinkster.invalid').pathname
  let serverMessage: string | undefined
  let code: string | undefined
  let body: unknown
  if (
    readMessage &&
    !response.bodyUsed &&
    response.headers.get('content-type')?.includes('application/json')
  ) {
    body = await response.json().catch(() => undefined)
    if (
      typeof body === 'object' &&
      body !== null &&
      'code' in body &&
      typeof body.code === 'string'
    ) {
      code = body.code.trim() || undefined
    }
    if (
      readMessage === 'envelope' &&
      typeof body === 'object' &&
      body !== null &&
      'error' in body &&
      typeof body.error === 'string'
    ) {
      code = body.error.trim() || undefined
    }
    if (
      typeof body === 'object' &&
      body !== null &&
      'message' in body &&
      typeof body.message === 'string'
    ) {
      serverMessage = body.message.trim() || undefined
    } else if (
      readMessage === 'error' &&
      typeof body === 'object' &&
      body !== null &&
      'error' in body &&
      typeof body.error === 'string'
    ) {
      serverMessage = body.error.trim() || undefined
    } else if (
      code !== undefined &&
      typeof body === 'object' &&
      body !== null &&
      'error' in body &&
      typeof body.error === 'string'
    ) {
      serverMessage = body.error.trim() || undefined
    }
  }
  const failure = new RequestFailure(
    method,
    path,
    response.status,
    serverMessage,
    undefined,
    code,
    body,
  )
  // Only explicitly selected responses retain their parsed detail for the Log.
  if (options?.logDetail && serverMessage !== undefined) report(failure, true)
  reportOutcome({
    method,
    path,
    ok: false,
    status: response.status,
    code,
    serverMessage,
  })
  return failure
}

export function requestFailureReason(
  error: unknown,
  reasons = {
    unanswered: 'The engine did not answer.',
    access: 'You do not have access.',
    server: 'The engine reported an error.',
  },
): string | undefined {
  if (error instanceof Error && error.name === 'TimeoutError')
    return reasons.unanswered
  if (error instanceof RequestFailure) {
    if (error.serverMessage !== undefined) return error.serverMessage
    if (error.status === undefined) return reasons.unanswered
  }
  if (
    !(error instanceof Error) ||
    !('status' in error) ||
    typeof error.status !== 'number'
  )
    return undefined
  if (
    'serverError' in error &&
    typeof error.serverError === 'string' &&
    error.serverError.trim() !== ''
  )
    return error.serverError
  if (
    'body' in error &&
    typeof error.body === 'object' &&
    error.body !== null
  ) {
    for (const key of ['message', 'detail'] as const) {
      const value: unknown = (error.body as Record<string, unknown>)[key]
      if (typeof value === 'string' && value.trim() !== '') return value
    }
  }
  if (error.status === 401 || error.status === 403) return reasons.access
  if (error.status >= 500 && error.status <= 599) return reasons.server
  return undefined
}
