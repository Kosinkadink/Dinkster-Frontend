import type { FetchLike } from './connection-contract.js'
import {
  ENGINE_ROUTES,
  LOCAL_UPLOAD_ROUTES,
  SUPERVISOR_ROUTES,
} from './http-routes.generated.js'
import { RequestFailure, requestFailure } from './request-failure.js'

/**
 * The one way the client calls a declared route. Route names, methods, and
 * path templates come from the route catalog (`http-routes.generated.ts`),
 * so a request can only name a declared route, and each area's client must
 * implement every frontend-audience route of its area (`RouteMethods`).
 *
 * Each area belongs to one listener at the address a client holds: the
 * engine, the supervisor, or the private local-upload proof listener. The
 * table an area sits in decides which transport its client is built on, so
 * a caller never chooses the listener.
 */

type EngineTable = typeof ENGINE_ROUTES
type SupervisorTable = typeof SUPERVISOR_ROUTES
type LocalUploadTable = typeof LOCAL_UPLOAD_ROUTES
type Routes = EngineTable & SupervisorTable & LocalUploadTable
const ROUTES: Routes = {
  ...ENGINE_ROUTES,
  ...SUPERVISOR_ROUTES,
  ...LOCAL_UPLOAD_ROUTES,
}
export type RouteArea = keyof Routes
export type EngineArea = keyof EngineTable
export type SupervisorArea = keyof SupervisorTable
export type LocalUploadArea = keyof LocalUploadTable
export type RouteName<A extends RouteArea> = keyof Routes[A] & string
type RouteIdentity = {
  [A in RouteArea]: { readonly area: A; readonly name: RouteName<A> }
}[RouteArea]

/** Label a diagnostic with the declared method and path template. */
export function routeLabel<A extends RouteArea, N extends RouteName<A>>(
  area: A,
  name: N,
): string {
  const route = (
    ROUTES[area] as Readonly<Record<string, { method: string; path: string }>>
  )[name]!
  return `${route.method} ${route.path}`
}

const routeMatchers = Object.entries(ROUTES)
  .flatMap(([area, routes]) =>
    Object.entries<{ readonly method: string; readonly path: string }>(
      routes,
    ).map(([name, route]) => ({
      identity: { area, name } as RouteIdentity,
      method: route.method,
      // Prefer static routes over parameter routes that can also match them.
      specificity: route.path.replace(/\{[^}]+\}/g, '').length,
      pattern: new RegExp(
        `^${route.path
          .split(/(\{[^}]+\})/)
          .map((part) => {
            const parameter = /^\{[^}:]+(?::(.*))?\}$/.exec(part)
            return parameter
              ? `(?:${parameter[1] ?? '[^/]+'})`
              : part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
          })
          .join('')}$`,
      ),
    })),
  )
  .sort((a, b) => b.specificity - a.specificity)

/** Identify a concrete request pathname without repeating route prefixes. */
export function matchRoute(
  method: string,
  pathname: string,
): RouteIdentity | undefined {
  return routeMatchers.find(
    (route) =>
      route.method === (method === 'HEAD' ? 'GET' : method) &&
      route.pattern.test(pathname),
  )?.identity
}

type RoutePath<
  A extends RouteArea,
  N extends RouteName<A>,
> = Routes[A][N] extends {
  readonly path: infer P extends string
}
  ? P
  : never
type ParamNames<P extends string> =
  P extends `${string}{${infer K}}${infer Rest}`
    ? (K extends `${infer Name}:${string}` ? Name : K) | ParamNames<Rest>
    : never

type RouteLocation<P extends string> = {
  readonly query?: Readonly<Record<string, string | readonly string[]>>
} & ([ParamNames<P>] extends [never]
  ? { readonly params?: undefined }
  : { readonly params: Readonly<Record<ParamNames<P>, string>> })

export type RouteRequest<P extends string> = RouteLocation<P> & {
  /** HEAD uses the GET declaration, as on the engine's automatic HEAD route. */
  readonly head?: true
  readonly headers?: Readonly<Record<string, string>>
  readonly signal?: AbortSignal
  readonly cache?: RequestCache
  readonly redirect?: RequestRedirect
  readonly keepalive?: boolean
  /** Leave refusals unread and silent when the caller handles them itself. */
  readonly ignoreFailure?: true
  readonly expectedStatuses?: readonly number[]
  readonly errorDetail?: false
  /** Record a refusal's message in the Log, for a caller that shows its own text. */
  readonly logDetail?: true
} & (
    | { readonly body?: unknown; readonly rawBody?: never }
    | { readonly body?: never; readonly rawBody: BodyInit }
  )

/** An area client: one method per frontend-audience route, named as the route. */
export type RouteMethods<A extends RouteArea> = {
  readonly [N in RouteName<A>]: (...args: never[]) => Promise<unknown>
}

/** Reaches the engine, through the connection's signed-in fetch. */
export interface RouteTransport {
  readonly baseUrl: string
  readonly fetchFn: FetchLike
  readonly listener?: 'engine'
}

/** Reaches the supervisor in front of the engine, which has no principal sign-in. */
export interface SupervisorTransport {
  readonly baseUrl: string
  readonly fetchFn: FetchLike
  readonly listener: 'supervisor'
}

/** Reaches only the direct loopback proof listener, without engine credentials. */
export interface LocalUploadTransport {
  readonly baseUrl: string
  readonly fetchFn: FetchLike
  readonly listener: 'local-upload'
}

type TransportFor<A extends RouteArea> = A extends SupervisorArea
  ? SupervisorTransport
  : A extends LocalUploadArea
    ? LocalUploadTransport
    : RouteTransport

/** Build a declared route URL for HTTP requests, sockets, and cache identity. */
export function routeUrl<A extends RouteArea, N extends RouteName<A>>(
  baseUrl: string,
  area: A,
  name: N,
  request: RouteLocation<RoutePath<A, N>>,
): string {
  const route = (
    ROUTES[area] as Readonly<Record<string, { readonly path: string }>>
  )[name]!
  const params = (request.params ?? {}) as Readonly<Record<string, string>>
  const path = route.path.replace(
    /\{([^}:]+)(?::[^}]+)?\}/g,
    (_, key: string) => encodeURIComponent(params[key]!),
  )
  const search = new URLSearchParams()
  for (const [key, value] of Object.entries(request.query ?? {})) {
    for (const item of typeof value === 'string' ? [value] : value)
      search.append(key, item)
  }
  const query = search.toString()
  return `${baseUrl}${path}${query === '' ? '' : `?${query}`}`
}

/**
 * A failure of a declared route that the caller found in an answer it read,
 * labeled with the route's method and path template.
 */
export function routeFailure<A extends RouteArea, N extends RouteName<A>>(
  area: A,
  name: N,
  status?: number,
  serverMessage?: string,
): RequestFailure {
  const route = (
    ROUTES[area] as Readonly<
      Record<string, { readonly method: string; readonly path: string }>
    >
  )[name]!
  return new RequestFailure(route.method, route.path, status, serverMessage)
}

// Bound the actual fetch (including body consumption), so retry cannot join a
// stuck shared read. Jobs, media transfers and installation writes have their
// own lifetimes. Starting sign-in only obtains the link, not browser approval.
const interactiveRoutes = new Set<object>([
  SUPERVISOR_ROUTES.supervisor.status,
  SUPERVISOR_ROUTES.home.projectInstallation,
  SUPERVISOR_ROUTES.installations.listInstallations,
  SUPERVISOR_ROUTES.installations.facts,
  SUPERVISOR_ROUTES.setup.planUpdate,
  ENGINE_ROUTES.identity.account,
  ENGINE_ROUTES.identity.startAccountSignIn,
  ENGINE_ROUTES.identity.principals,
  ENGINE_ROUTES.projects.listProjects,
  ENGINE_ROUTES.projects.getProject,
  ENGINE_ROUTES.projects.needs,
  ENGINE_ROUTES.projects.outputs,
  ENGINE_ROUTES.projects.usage,
  ENGINE_ROUTES.libraryBrowse.listRecords,
  ENGINE_ROUTES.catalog.nodes,
])

/**
 * Send a declared route. Answers outside 2xx and `expectedStatuses` throw
 * `RequestFailure` carrying the engine's error code and message.
 */
export async function callRoute<A extends RouteArea, N extends RouteName<A>>(
  transport: TransportFor<A>,
  area: A,
  name: N,
  request: RouteRequest<RoutePath<A, N>>,
): Promise<Response> {
  const route = (
    ROUTES[area] as Readonly<Record<string, { readonly method: string }>>
  )[name]!
  if (request.head && route.method !== 'GET')
    throw new Error('Only a declared GET route supports HEAD')
  let signal = request.signal
  if (interactiveRoutes.has(route)) {
    const deadline = AbortSignal.timeout(30_000)
    signal = signal ? AbortSignal.any([signal, deadline]) : deadline
  }
  // Native browser fetch must not receive the transport object as its receiver.
  const { fetchFn } = transport
  const response = await fetchFn(
    routeUrl(transport.baseUrl, area, name, request),
    {
      method: request.head ? 'HEAD' : route.method,
      ...(request.body === undefined && request.headers === undefined
        ? {}
        : {
            headers: {
              ...request.headers,
              ...(request.body === undefined
                ? {}
                : { 'Content-Type': 'application/json' }),
            },
          }),
      ...(request.body === undefined
        ? request.rawBody === undefined
          ? {}
          : { body: request.rawBody }
        : { body: JSON.stringify(request.body) }),
      ...(signal === undefined ? {} : { signal }),
      ...(request.cache === undefined ? {} : { cache: request.cache }),
      ...(request.redirect === undefined ? {} : { redirect: request.redirect }),
      ...(request.keepalive === undefined
        ? {}
        : { keepalive: request.keepalive }),
      ...(request.expectedStatuses === undefined
        ? {}
        : { expectedStatuses: request.expectedStatuses }),
    },
  )
  if (
    !response.ok &&
    !request.ignoreFailure &&
    !request.expectedStatuses?.includes(response.status)
  )
    throw await requestFailure(
      response,
      request.errorDetail ?? true,
      request.logDetail ? { logDetail: true } : undefined,
    )
  return response
}
