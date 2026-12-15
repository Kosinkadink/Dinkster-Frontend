/**
 * Supervisor status client (protocol 1).
 *
 * A Dinkster deployment may put `dinkster-supervisor` in front of the engine: a
 * layer-0 process that owns the public port, binds in milliseconds, and
 * proxies to the engine once healthy. The shared wire surface is:
 *
 *   GET  /supervisor/status         -> { protocol, state, detail?, engine?, progress? }
 *   POST /supervisor/engine/restart -> 200 | 409 {"error":"restart-unavailable", "message"?}
 *
 * The always-on process also serves GET /supervisor/engine/log, returning
 * { available, text, truncated } for the open installation, even with its
 * engine stopped. Engine-only routes before readiness answer
 * 503 {"error":"engine-not-ready", "state":..., "status":"/supervisor/status"}.
 *
 * Standalone `dinkster-serve` has none of this: /supervisor/status is a plain
 * engine 404, which the probe reports as 'absent' so callers stop asking.
 * All optional fields are omitted-when-unknown, never null. The protocol
 * grows additively, so unknown fields pass through unread.
 */
import type { FetchLike } from './connection-contract.js'
import {
  fetchRequest,
  RequestFailure,
  requestFetch,
  requestFailure,
  requestFailureReason,
} from './request-failure.js'

export type SupervisorState = 'starting' | 'ready' | 'failed' | 'stopped'
export type LibraryPause = 'updating' | 'moving'

export interface SupervisorProgress {
  readonly done: number
  readonly total: number
  readonly phase?: string
}

export interface SupervisorStatus {
  readonly protocol: number
  readonly state: SupervisorState
  readonly detail?: string
  readonly libraryPause?: LibraryPause
  readonly reason?: { readonly code: string; readonly detail?: string }
  readonly engine?: { readonly pid?: number; readonly exitCode?: number }
  /**
   * Composition narration. Present DURING state 'ready' while packs still
   * compose (the supervisor flips ready at the engine's first healthy
   * answer); absent once composed. Never null.
   */
  readonly progress?: SupervisorProgress
  /**
   * The always-on Dinkster process answers with role 'home': it serves the
   * page with no engine, counts the installations on its machine, and names
   * the installation whose engine is open, if any.
   */
  readonly role?: 'home'
  readonly homeId?: string
  readonly installations?: number
  readonly installationFrontend?: string
  readonly openFolder?: boolean
  readonly projectsFolder?: string
  readonly updating?: boolean
  readonly frontendBuild?: string
  readonly open?: {
    readonly root: string
    readonly engine: string
    readonly name?: string
    readonly installationId?: string
  }
}

/** The always-on process answers and no installation's engine is open. */
export const noEngineOpen = (status: SupervisorStatus | undefined): boolean =>
  status?.role === 'home' && status.open === undefined

/**
 * One probe outcome, trichotomous on purpose:
 * - 'status': a supervisor answered; poll it.
 * - 'absent': the server answered CONCLUSIVELY without a supervisor (404/410
 *   from standalone dinkster-serve, or a 200 that is not a supervisor status) -
 *   stop asking, the WS status is truth.
 * - 'unreachable': no conclusive answer - the whole server may be down, a
 *   supervisor has not bound yet, or it answered a transient 5xx/auth error.
 */
export type SupervisorProbe =
  | { readonly kind: 'status'; readonly status: SupervisorStatus }
  | { readonly kind: 'absent' }
  | { readonly kind: 'unreachable'; readonly error: string }

const SUPERVISOR_STATES: readonly string[] = ['starting', 'ready', 'failed', 'stopped']

const parseProgress = (raw: unknown): SupervisorProgress | undefined => {
  if (typeof raw !== 'object' || raw === null) return undefined
  const p = raw as { done?: unknown; total?: unknown; phase?: unknown }
  if (typeof p.done !== 'number' || typeof p.total !== 'number') return undefined
  return {
    done: p.done,
    total: p.total,
    ...(typeof p.phase === 'string' ? { phase: p.phase } : {}),
  }
}

/** Strict-enough parse: wrong shapes degrade to undefined, never throw. */
export const parseSupervisorStatus = (raw: unknown): SupervisorStatus | undefined => {
  if (typeof raw !== 'object' || raw === null) return undefined
  const s = raw as {
    protocol?: unknown
    state?: unknown
    detail?: unknown
    libraryPause?: unknown
    reason?: unknown
    engine?: unknown
    progress?: unknown
    role?: unknown
    homeId?: unknown
    installations?: unknown
    installationFrontend?: unknown
    openFolder?: unknown
    projectsFolder?: unknown
    updating?: unknown
    frontendBuild?: unknown
    open?: unknown
  }
  if (typeof s.protocol !== 'number') return undefined
  if (typeof s.state !== 'string' || !SUPERVISOR_STATES.includes(s.state)) return undefined
  const engine =
    typeof s.engine === 'object' && s.engine !== null
      ? (() => {
          const e = s.engine as { pid?: unknown; exitCode?: unknown }
          return {
            ...(typeof e.pid === 'number' ? { pid: e.pid } : {}),
            ...(typeof e.exitCode === 'number' ? { exitCode: e.exitCode } : {}),
          }
        })()
      : undefined
  const progress = parseProgress(s.progress)
  const reason = s.reason as { code?: unknown; detail?: unknown } | null | undefined
  const open = s.open as { root?: unknown; engine?: unknown; name?: unknown; installationId?: unknown } | null | undefined
  return {
    protocol: s.protocol,
    state: s.state as SupervisorState,
    ...(typeof s.detail === 'string' ? { detail: s.detail } : {}),
    ...(s.libraryPause === 'updating' || s.libraryPause === 'moving' ? { libraryPause: s.libraryPause } : {}),
    ...(s.state === 'failed' && typeof reason === 'object' && reason !== null
      && typeof reason.code === 'string'
      ? { reason: { code: reason.code, ...(typeof reason.detail === 'string' ? { detail: reason.detail } : {}) } }
      : {}),
    ...(engine !== undefined ? { engine } : {}),
    ...(progress !== undefined ? { progress } : {}),
    ...(s.role === 'home' ? { role: 'home' as const } : {}),
    ...(typeof s.homeId === 'string' ? { homeId: s.homeId } : {}),
    ...(typeof s.installations === 'number' ? { installations: s.installations } : {}),
    ...(typeof s.installationFrontend === 'string' ? { installationFrontend: s.installationFrontend } : {}),
    ...(typeof s.openFolder === 'boolean' ? { openFolder: s.openFolder } : {}),
    ...(typeof s.projectsFolder === 'string' ? { projectsFolder: s.projectsFolder } : {}),
    ...(typeof s.updating === 'boolean' ? { updating: s.updating } : {}),
    ...(typeof s.frontendBuild === 'string' ? { frontendBuild: s.frontendBuild } : {}),
    ...(typeof open === 'object' && open !== null && typeof open.root === 'string' && typeof open.engine === 'string'
      ? {
          open: {
            root: open.root,
            engine: open.engine,
            ...(typeof open.name === 'string' ? { name: open.name } : {}),
            ...(typeof open.installationId === 'string' ? { installationId: open.installationId } : {}),
          },
        }
      : {}),
  }
}

export function classifySupervisorBody(raw: unknown): SupervisorProbe {
  const status = parseSupervisorStatus(raw)
  // A 200 whose body is not a supervisor status is some OTHER responder
  // (SPA fallback, unrelated service): conclusively not a supervisor.
  return status ? { kind: 'status', status } : { kind: 'absent' }
}

/**
 * Classify a supervisor status response or transport error into the trichotomous
 * probe outcome without issuing HTTP requests directly.
 */
export async function classifySupervisorResponse(res: Response): Promise<SupervisorProbe> {
  // Only a conclusive miss reads as "no supervisor": 404/410 (standalone
  // dinkster-serve). A 5xx/auth failure is a supervisor that could not answer -
  // treating it as absence would stop the poll loop for good on a transient
  // hiccup and never fire onReady (the CL1 transient-vs-absent rule).
  if (res.status === 404 || res.status === 410) return { kind: 'absent' }
  if (!res.ok) {
    return { kind: 'unreachable', error: requestFailureReason(await requestFailure(res)) ?? 'The engine status could not be loaded.' }
  }
  try {
    return classifySupervisorBody(await res.json())
  } catch {
    return { kind: 'absent' }
  }
}

export function classifySupervisorError(error: unknown): SupervisorProbe {
  return { kind: 'unreachable', error: requestFailureReason(error) ?? 'The engine status could not be loaded.' }
}

/**
 * POST /supervisor/engine/restart. `ok: false` covers both the contract's
 * 409 {"error":"restart-unavailable"} and transport failures.
 */
export async function restartSupervisorEngine(
  baseUrl: string,
  fetchFn: FetchLike = fetchRequest,
): Promise<{ ok: true } | { ok: false; error: string }> {
  try {
    const res = await requestFetch(fetchFn)(`${baseUrl}/supervisor/engine/restart`, { method: 'POST' })
    if (res.ok) return { ok: true }
    let error = requestFailureReason(await requestFailure(res.clone())) ?? 'The engine could not be restarted.'
    try {
      const body = (await res.json()) as { error?: unknown; detail?: unknown; message?: unknown }
      if (typeof body.error === 'string') error = body.error
      if (typeof body.detail === 'string') error += `: ${body.detail}`
      // The always-on process explains a refusal for people; show that alone.
      if (typeof body.message === 'string') error = body.message
    } catch {
      /* A non-JSON body has no human-readable message. */
    }
    return { ok: false, error }
  } catch (e) {
    return { ok: false, error: requestFailureReason(e) ?? 'The engine could not be restarted.' }
  }
}

/** Read the open installation's real engine log; never substitute status or client logs. */
export async function fetchSupervisorEngineLog(
  baseUrl: string,
  fetchFn: FetchLike = fetchRequest,
): Promise<
  | { readonly ok: true; readonly available: boolean; readonly text: string; readonly truncated: boolean }
  | { readonly ok: false; readonly error: string }
> {
  try {
    const response = await requestFetch(fetchFn)(`${baseUrl}/supervisor/engine/log`)
    if (!response.ok) return { ok: false, error: requestFailureReason(await requestFailure(response, false)) ?? 'The engine log could not be loaded.' }
    const body: unknown = await response.json()
    if (typeof body !== 'object' || body === null) return { ok: false, error: 'Invalid engine log response' }
    const log = body as { available?: unknown; text?: unknown; truncated?: unknown }
    if (typeof log.available !== 'boolean' || typeof log.text !== 'string' || typeof log.truncated !== 'boolean') {
      return { ok: false, error: 'Invalid engine log response' }
    }
    return { ok: true, available: log.available, text: log.text, truncated: log.truncated }
  } catch (error) {
    return { ok: false, error: requestFailureReason(error) ?? 'The engine log could not be loaded.' }
  }
}

/**
 * The supervisor's pre-ready gate on proxied routes: 503 with this body.
 * DinksterConnection.fetchSchemas throws this instead of a generic error so
 * the app can render "Dinkster is starting" rather than a connection failure.
 */
export class EngineNotReadyError extends Error {
  readonly state: string
  constructor(state: string) {
    super(`engine not ready (supervisor state: ${state})`)
    this.name = 'EngineNotReadyError'
    this.state = state
  }
}

/** Recognize the 503 engine-not-ready body; undefined for anything else. */
export const parseEngineNotReady = (raw: unknown): { state: string } | undefined => {
  if (typeof raw !== 'object' || raw === null) return undefined
  const b = raw as { error?: unknown; state?: unknown }
  if (b.error !== 'engine-not-ready') return undefined
  return { state: typeof b.state === 'string' ? b.state : 'starting' }
}

function resolveSupervisorFetch(fetchFn: FetchLike | undefined): FetchLike {
  return fetchFn === undefined ? fetchRequest : requestFetch(fetchFn)
}

function joinSupervisorBase(baseUrl: string | undefined, path: string): string {
  const base = (baseUrl ?? '').replace(/\/$/, '')
  return `${base}${path}`
}

/** Issue a `GET /supervisor/status` request against `origin`. */
export async function fetchSupervisorStatusResponse(
  origin: string,
  options?: {
    readonly signal?: AbortSignal | undefined
    readonly headers?: Readonly<Record<string, string>> | undefined
    readonly expectedStatuses?: readonly number[] | undefined
    readonly fetchFn?: FetchLike | undefined
  },
): Promise<Response> {
  return resolveSupervisorFetch(options?.fetchFn)(joinSupervisorBase(origin, '/supervisor/status'), {
    cache: 'no-store',
    ...(options?.headers === undefined ? {} : { headers: options.headers }),
    ...(options?.expectedStatuses === undefined ? {} : { expectedStatuses: options.expectedStatuses }),
    ...(options?.signal === undefined ? {} : { signal: options.signal }),
  })
}

/** Issue an observed `HEAD` reachability probe against `href`. */
export async function probeOriginHead(
  href: string,
  options?: {
    readonly signal?: AbortSignal | undefined
    readonly fetchFn?: FetchLike | undefined
  },
): Promise<Response> {
  return resolveSupervisorFetch(options?.fetchFn)(href, {
    method: 'HEAD',
    cache: 'no-store',
    ...(options?.signal === undefined ? {} : { signal: options.signal }),
  })
}

/**
 * Issue an opaque `no-cors` probe against a cross-origin installation frontend.
 * Opaque responses answer with status 0, so we bypass `requestFetch` failure
 * classification and return `true` when the origin answers at all.
 */
export async function probeNoCorsOrigin(
  href: string,
  options?: {
    readonly signal?: AbortSignal | undefined
    readonly fetchFn?: typeof fetch | undefined
  },
): Promise<boolean> {
  return (options?.fetchFn ?? fetch)(href, {
    mode: 'no-cors',
    cache: 'no-store',
    ...(options?.signal === undefined ? {} : { signal: options.signal }),
  }).then(
    () => true,
    () => false,
  )
}

/** `POST /supervisor/engine` to open or switch the supervised installation engine. */
export async function selectSupervisorEngine<T = SupervisorStatus & { message?: string; error?: string }>(
  installation: unknown,
  options?: {
    readonly baseUrl?: string | undefined
    readonly fetchFn?: FetchLike | undefined
  },
): Promise<T> {
  const response = await resolveSupervisorFetch(options?.fetchFn)(
    joinSupervisorBase(options?.baseUrl, '/supervisor/engine'),
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(installation),
    },
  )
  if (!response.ok) throw await requestFailure(response)
  return (await response.json()) as T
}

/** `POST /supervisor/engine/{stop|restart}` throwing a detailed `RequestFailure` on refusal. */
export async function controlSupervisorEngine(
  operation: 'stop' | 'restart',
  options?: {
    readonly baseUrl?: string | undefined
    readonly fetchFn?: FetchLike | undefined
  },
): Promise<void> {
  const response = await resolveSupervisorFetch(options?.fetchFn)(
    joinSupervisorBase(options?.baseUrl, `/supervisor/engine/${operation}`),
    { method: 'POST', cache: 'no-store' },
  )
  if (!response.ok) throw await requestFailure(response, true, { logDetail: true })
}

/** `GET /supervisor/installations` returning the supervisor's registered installations payload. */
export async function fetchSupervisorInstallations<T = {
  readonly installations: readonly {
    readonly root: string
    readonly name?: string
    readonly installationId?: string
    readonly frontend?: unknown
  }[]
}>(options?: {
  readonly baseUrl?: string | undefined
  readonly signal?: AbortSignal | undefined
  readonly allowNonOk?: boolean | undefined
  readonly fetchFn?: FetchLike | undefined
}): Promise<{ readonly ok: boolean; readonly status: number; readonly data: T | undefined }> {
  const response = await resolveSupervisorFetch(options?.fetchFn)(
    joinSupervisorBase(options?.baseUrl, '/supervisor/installations'),
    {
      cache: 'no-store',
      ...(options?.signal === undefined ? {} : { signal: options.signal }),
    },
  )
  if (!response.ok) {
    if (options?.allowNonOk) return { ok: false, status: response.status, data: undefined }
    throw await requestFailure(response)
  }
  return { ok: true, status: response.status, data: (await response.json()) as T }
}

/** `GET /supervisor/projects/{project}/installation`. */
export async function fetchSupervisorProjectInstallation(
  project: string,
  options?: {
    readonly baseUrl?: string | undefined
    readonly fetchFn?: FetchLike | undefined
  },
): Promise<{ readonly root: string | null; readonly installationId?: unknown }> {
  const response = await resolveSupervisorFetch(options?.fetchFn)(
    joinSupervisorBase(options?.baseUrl, `/supervisor/projects/${encodeURIComponent(project)}/installation`),
    { cache: 'no-store' },
  )
  if (!response.ok) throw await requestFailure(response)
  return (await response.json()) as { readonly root: string | null; readonly installationId?: unknown }
}

/** `PUT /supervisor/projects/{project}/installation`. */
export async function putSupervisorProjectInstallation(
  project: string,
  body: { readonly root: string | null; readonly revision: number },
  options?: {
    readonly baseUrl?: string | undefined
    readonly fetchFn?: FetchLike | undefined
  },
): Promise<void> {
  const response = await resolveSupervisorFetch(options?.fetchFn)(
    joinSupervisorBase(options?.baseUrl, `/supervisor/projects/${encodeURIComponent(project)}/installation`),
    {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    },
  )
  if (!response.ok) throw await requestFailure(response)
}

/** `POST /supervisor/projects/{project}/folder`. */
export async function openSupervisorProjectFolder(
  project: string,
  options?: {
    readonly baseUrl?: string | undefined
    readonly fetchFn?: FetchLike | undefined
  },
): Promise<void> {
  const response = await resolveSupervisorFetch(options?.fetchFn)(
    joinSupervisorBase(options?.baseUrl, `/supervisor/projects/${encodeURIComponent(project)}/folder`),
    { method: 'POST' },
  )
  if (!response.ok) throw await requestFailure(response)
}

/** `GET /supervisor/folders/places`. */
export async function fetchSupervisorFolderPlaces<T>(options?: {
  readonly baseUrl?: string | undefined
  readonly signal?: AbortSignal | undefined
  readonly fetchFn?: FetchLike | undefined
}): Promise<T> {
  const response = await resolveSupervisorFetch(options?.fetchFn)(
    joinSupervisorBase(options?.baseUrl, '/supervisor/folders/places'),
    {
      cache: 'no-store',
      ...(options?.signal === undefined ? {} : { signal: options.signal }),
    },
  )
  if (!response.ok) throw await requestFailure(response)
  return (await response.json()) as T
}

/** `GET /supervisor/folders?...`. */
export async function fetchSupervisorFolderListing<T>(
  query: { readonly path: string; readonly nearest?: boolean | undefined },
  options?: {
    readonly baseUrl?: string | undefined
    readonly signal?: AbortSignal | null | undefined
    readonly fetchFn?: FetchLike | undefined
  },
): Promise<{ readonly ok: true; readonly listing: T } | { readonly ok: false; readonly status: number }> {
  const params = new URLSearchParams({
    path: query.path,
    ...(query.nearest ? { nearest: 'true' } : {}),
  })
  const response = await resolveSupervisorFetch(options?.fetchFn)(
    joinSupervisorBase(options?.baseUrl, `/supervisor/folders?${params}`),
    { cache: 'no-store', signal: options?.signal ?? null },
  )
  if (!response.ok) return { ok: false, status: response.status }
  return { ok: true, listing: (await response.json()) as T }
}

/** `POST /supervisor/folders/create`. */
export async function createSupervisorFolder(
  parent: string,
  name: string,
  options?: {
    readonly baseUrl?: string | undefined
    readonly fetchFn?: FetchLike | undefined
  },
): Promise<{ readonly path: string }> {
  const response = await resolveSupervisorFetch(options?.fetchFn)(
    joinSupervisorBase(options?.baseUrl, '/supervisor/folders/create'),
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ parent, name }),
    },
  )
  if (!response.ok) throw new Error('Could not make the folder.')
  return (await response.json()) as { readonly path: string }
}

/** `GET /supervisor/setup/active` returning `undefined` on non-OK or unreachable supervisor. */
export async function fetchSupervisorActiveSetupJob<T>(options?: {
  readonly baseUrl?: string | undefined
  readonly fetchFn?: FetchLike | undefined
}): Promise<T | null | undefined> {
  try {
    const response = await resolveSupervisorFetch(options?.fetchFn)(
      joinSupervisorBase(options?.baseUrl, '/supervisor/setup/active'),
      { cache: 'no-store' },
    )
    if (!response.ok) return undefined
    const body = (await response.json()) as { readonly activeJob?: T | null }
    return body.activeJob ?? null
  } catch {
    return undefined
  }
}

/** Perform a `/supervisor/setup{path}` request, parsing structured error codes on refusal. */
export async function requestSupervisorSetup<T>(
  path: string,
  init?: RequestInit,
  options?: {
    readonly baseUrl?: string | undefined
    readonly fetchFn?: FetchLike | undefined
  },
): Promise<
  | { readonly ok: true; readonly body: T }
  | { readonly ok: false; readonly code: string; readonly failure: RequestFailure }
> {
  const response = await resolveSupervisorFetch(options?.fetchFn)(
    joinSupervisorBase(options?.baseUrl, `/supervisor/setup${path}`),
    { ...init, cache: 'no-store' },
  )
  if (!response.ok) {
    const body = (await response.clone().json().catch(() => undefined)) as { error?: unknown } | undefined
    const code = typeof body?.error === 'string' ? body.error : 'connection-failed'
    return { ok: false, code, failure: await requestFailure(response) }
  }
  return { ok: true, body: (await response.json()) as T }
}

/**
 * Perform a JSON `/supervisor/{subpath}` request (installations facts, space,
 * history, usage, git-refs, sandbox, jobs, removal/restore/update plans).
 */
export async function requestSupervisorJson<T>(
  subpath: string,
  init?: RequestInit,
  options?: {
    readonly baseUrl?: string | undefined
    readonly logDetail?: boolean | undefined
    readonly onConflictBody?: ((body: unknown) => void) | undefined
    readonly returnBadRequestFailure?: boolean | undefined
    readonly fetchFn?: FetchLike | undefined
  },
): Promise<T> {
  const normalized = subpath.startsWith('/') ? subpath.slice(1) : subpath
  const response = await resolveSupervisorFetch(options?.fetchFn)(
    joinSupervisorBase(options?.baseUrl, `/supervisor/${normalized}`),
    { ...init, cache: 'no-store' },
  )
  if (!response.ok) {
    if (options?.onConflictBody && response.status === 409) {
      const body: unknown = await response.clone().json().catch(() => undefined)
      options.onConflictBody(body)
    }
    throw await requestFailure(
      response,
      true,
      options?.logDetail ? { logDetail: true } : undefined,
    )
  }
  return (await response.json()) as T
}

/** Perform a `/supervisor/{subpath}` mutation whose success response body is unused. */
export async function sendSupervisorMutation(
  subpath: string,
  init: RequestInit,
  options?: {
    readonly baseUrl?: string | undefined
    readonly logDetail?: boolean | undefined
    readonly fetchFn?: FetchLike | undefined
  },
): Promise<void> {
  const normalized = subpath.startsWith('/') ? subpath.slice(1) : subpath
  const response = await resolveSupervisorFetch(options?.fetchFn)(
    joinSupervisorBase(options?.baseUrl, `/supervisor/${normalized}`),
    { ...init, cache: 'no-store' },
  )
  if (!response.ok) {
    throw await requestFailure(
      response,
      true,
      options?.logDetail ? { logDetail: true } : undefined,
    )
  }
}
