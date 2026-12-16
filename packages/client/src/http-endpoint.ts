import type { FetchLike } from './connection-contract.js'
import { ENGINE_ROUTES } from './http-routes.generated.js'
import { requestFailure } from './request-failure.js'

/**
 * The one way the client calls a declared engine route. Route names, methods,
 * and path templates come from the engine's route catalog
 * (`http-routes.generated.ts`), so a request can only name a route the
 * engine declares, and each area's client must implement every
 * frontend-audience route of its area (`RouteMethods`).
 */

type Routes = typeof ENGINE_ROUTES
export type RouteArea = keyof Routes
export type RouteName<A extends RouteArea> = keyof Routes[A] & string
type RoutePath<
  A extends RouteArea,
  N extends RouteName<A>,
> = Routes[A][N] extends {
  readonly path: infer P extends string
}
  ? P
  : never
type ParamNames<P extends string> =
  P extends `${string}{${infer K}}${infer Rest}` ? K | ParamNames<Rest> : never

type RouteLocation<P extends string> = {
  readonly query?: Readonly<Record<string, string>>
} & ([ParamNames<P>] extends [never]
  ? { readonly params?: undefined }
  : { readonly params: Readonly<Record<ParamNames<P>, string>> })

export type RouteRequest<P extends string> = RouteLocation<P> & {
  readonly body?: unknown
  readonly signal?: AbortSignal
  readonly cache?: RequestCache
  readonly redirect?: RequestRedirect
  readonly headers?: HeadersInit
  readonly expectedStatuses?: readonly number[]
  readonly errorDetail?: false
}

/** An area client: one method per frontend-audience route, named as the route. */
export type RouteMethods<A extends RouteArea> = {
  readonly [N in RouteName<A>]: (...args: never[]) => Promise<unknown>
}

export interface RouteTransport {
  readonly baseUrl: string
  readonly fetchFn: FetchLike
}

/** Build a declared route URL for HTTP requests, sockets, and cache identity. */
export function routeUrl<A extends RouteArea, N extends RouteName<A>>(
  baseUrl: string,
  area: A,
  name: N,
  request: RouteLocation<RoutePath<A, N>>,
): string {
  const route = ENGINE_ROUTES[area][name] as {
    readonly path: string
  }
  const params = (request.params ?? {}) as Readonly<Record<string, string>>
  const path = route.path.replace(/\{([^}]+)\}/g, (_, key: string) =>
    encodeURIComponent(params[key]!),
  )
  const query = new URLSearchParams(request.query).toString()
  return `${baseUrl}${path}${query === '' ? '' : `?${query}`}`
}

/**
 * Send a declared route. Answers outside 2xx and `expectedStatuses` throw
 * `RequestFailure` carrying the engine's error code and message.
 */
export async function callRoute<A extends RouteArea, N extends RouteName<A>>(
  transport: RouteTransport,
  area: A,
  name: N,
  request: RouteRequest<RoutePath<A, N>>,
): Promise<Response> {
  const route = ENGINE_ROUTES[area][name] as { readonly method: string }
  const headers = new Headers(request.headers)
  if (request.body !== undefined && !headers.has('Content-Type'))
    headers.set('Content-Type', 'application/json')
  const response = await transport.fetchFn(
    routeUrl(transport.baseUrl, area, name, request),
    {
      method: route.method,
      ...(request.body === undefined
        ? {}
        : {
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(request.body),
          }),
      ...(request.headers === undefined ? {} : { headers }),
      ...(request.signal === undefined ? {} : { signal: request.signal }),
      ...(request.cache === undefined ? {} : { cache: request.cache }),
      ...(request.redirect === undefined ? {} : { redirect: request.redirect }),
      ...(request.expectedStatuses === undefined
        ? {}
        : { expectedStatuses: request.expectedStatuses }),
    },
  )
  if (!response.ok && !request.expectedStatuses?.includes(response.status))
    throw await requestFailure(response, request.errorDetail ?? 'envelope')
  return response
}
