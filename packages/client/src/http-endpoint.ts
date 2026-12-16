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
type RoutePath<A extends RouteArea, N extends RouteName<A>> = Routes[A][N] extends {
  readonly path: infer P extends string
}
  ? P
  : never
type ParamNames<P extends string> = P extends `${string}{${infer K}}${infer Rest}`
  ? K | ParamNames<Rest>
  : never

export type RouteRequest<P extends string> = {
  readonly query?: Readonly<Record<string, string>>
  readonly body?: unknown
  readonly signal?: AbortSignal
  readonly cache?: RequestCache
  readonly redirect?: RequestRedirect
  readonly errorDetail?: false
  readonly onResponse?: (response: Response) => Promise<void>
} & ([ParamNames<P>] extends [never]
  ? { readonly params?: undefined }
  : { readonly params: Readonly<Record<ParamNames<P>, string>> })

/** An area client: one method per frontend-audience route, named as the route. */
export type RouteMethods<A extends RouteArea> = {
  readonly [N in RouteName<A>]: (...args: never[]) => Promise<unknown>
}

export interface RouteTransport {
  readonly baseUrl: string
  readonly fetchFn: FetchLike
}

/**
 * Send a declared route. Answers outside 2xx throw `RequestFailure` carrying
 * the engine's error code and message.
 */
export async function callRoute<A extends RouteArea, N extends RouteName<A>>(
  transport: RouteTransport,
  area: A,
  name: N,
  request: RouteRequest<RoutePath<A, N>>,
): Promise<Response> {
  const route = ENGINE_ROUTES[area][name] as {
    readonly method: string
    readonly path: string
  }
  const params = (request.params ?? {}) as Readonly<Record<string, string>>
  const path = route.path.replace(/\{([^}]+)\}/g, (_, key: string) =>
    encodeURIComponent(params[key]!),
  )
  const query = new URLSearchParams(request.query).toString()
  const response = await transport.fetchFn(
    `${transport.baseUrl}${path}${query === '' ? '' : `?${query}`}`,
    {
      method: route.method,
      ...(request.body === undefined
        ? {}
        : {
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(request.body),
          }),
      ...(request.signal === undefined ? {} : { signal: request.signal }),
      ...(request.cache === undefined ? {} : { cache: request.cache }),
      ...(request.redirect === undefined ? {} : { redirect: request.redirect }),
    },
  )
  await request.onResponse?.(response)
  if (!response.ok) throw await requestFailure(response, request.errorDetail ?? 'envelope')
  return response
}
