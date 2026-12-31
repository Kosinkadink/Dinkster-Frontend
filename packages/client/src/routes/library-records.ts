import type { LibraryRecordPatch } from '../dinkster-library-api.js'
import {
  callRoute,
  type RouteMethods,
  type RouteTransport,
} from '../http-endpoint.js'

export class LibraryRecordsRoutes implements RouteMethods<'libraryRecords'> {
  constructor(private readonly transport: RouteTransport) {}

  create(body: {
    readonly scope: string
    readonly name: string
    readonly digest: string
    readonly mediaType: string
    readonly labels?: readonly string[]
    readonly folder?: string
    readonly project?: string
  }): Promise<Response> {
    return callRoute(this.transport, 'libraryRecords', 'create', { body, logDetail: true })
  }

  delete(recordId: string, scope: string): Promise<Response> {
    return callRoute(this.transport, 'libraryRecords', 'delete', {
      params: { recordId },
      query: { scope },
      expectedStatuses: [404],
    })
  }

  get(recordId: string, scope: string, signal?: AbortSignal): Promise<Response> {
    return callRoute(this.transport, 'libraryRecords', 'get', {
      params: { recordId },
      query: { scope },
      ...(signal ? { signal } : {}),
      expectedStatuses: [404],
    })
  }

  resultOffer(
    token: string,
    scope: string,
    signal?: AbortSignal,
  ): Promise<Response> {
    return callRoute(this.transport, 'libraryRecords', 'resultOffer', {
      params: { token },
      query: { scope },
      cache: 'no-store',
      ...(signal === undefined ? {} : { signal }),
      expectedStatuses: [404],
    })
  }

  terminalResult(jobRef: string, scope: string): Promise<Response> {
    return callRoute(this.transport, 'libraryRecords', 'terminalResult', {
      params: { jobRef },
      query: { scope },
      cache: 'no-store',
      expectedStatuses: [404],
    })
  }

  update(recordId: string, body: LibraryRecordPatch): Promise<Response> {
    return callRoute(this.transport, 'libraryRecords', 'update', {
      params: { recordId },
      body,
      expectedStatuses: [409],
      logDetail: true,
    })
  }
}
