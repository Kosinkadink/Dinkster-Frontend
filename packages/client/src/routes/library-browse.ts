import {
  callRoute,
  type RouteMethods,
  type RouteTransport,
} from '../http-endpoint.js'

/** Query-first discovery of library records, shared by the engine and Home. */
export class LibraryBrowseRoutes implements RouteMethods<'libraryBrowse'> {
  constructor(private readonly transport: RouteTransport) {}

  listRecords(req: {
    readonly scope: string
    readonly query?: string
    readonly label?: string
    readonly mediaType?: string
    readonly project?: string
    readonly limit?: number
    readonly cursor?: string
  }): Promise<Response> {
    const query: Record<string, string> = { scope: req.scope }
    if (req.query !== undefined && req.query !== '') query['q'] = req.query
    if (req.label !== undefined) query['label'] = req.label
    if (req.mediaType !== undefined) query['mediaType'] = req.mediaType
    if (req.project !== undefined) query['project'] = req.project
    if (req.limit !== undefined) query['limit'] = String(req.limit)
    if (req.cursor !== undefined) query['cursor'] = req.cursor
    return callRoute(this.transport, 'libraryBrowse', 'listRecords', { query })
  }
}
