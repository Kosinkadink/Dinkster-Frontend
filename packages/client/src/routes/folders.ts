import {
  callRoute,
  type RouteMethods,
  type SupervisorTransport,
} from '../http-endpoint.js'

/**
 * Home's folder chooser. Only a page on Home's machine browses or creates
 * folders; another machine gets no places.
 */
export class FoldersRoutes implements RouteMethods<'folders'> {
  constructor(private readonly transport: SupervisorTransport) {}

  /** The places to start choosing from. */
  async places<T>(signal?: AbortSignal): Promise<T> {
    const response = await callRoute(this.transport, 'folders', 'places', {
      cache: 'no-store',
      ...(signal === undefined ? {} : { signal }),
    })
    return (await response.json()) as T
  }

  /** A folder's child folders; `nearest` falls back to the closest existing parent. */
  async listing<T>(
    query: { readonly path: string; readonly nearest?: boolean | undefined },
    signal?: AbortSignal,
  ): Promise<T> {
    const response = await callRoute(this.transport, 'folders', 'listing', {
      query: { path: query.path, ...(query.nearest ? { nearest: 'true' } : {}) },
      cache: 'no-store',
      ...(signal === undefined ? {} : { signal }),
    })
    return (await response.json()) as T
  }

  /** Make a child folder; answers its canonical path. */
  async create(parent: string, name: string): Promise<{ readonly path: string }> {
    const response = await callRoute(this.transport, 'folders', 'create', {
      body: { parent, name },
    })
    return (await response.json()) as { readonly path: string }
  }
}
