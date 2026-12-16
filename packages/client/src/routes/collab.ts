import type {
  CollabClientOp,
  CollabDocumentKind,
  WorkflowDocument,
} from '@dinkster/core'
import {
  callRoute,
  routeUrl,
  type RouteMethods,
  type RouteTransport,
} from '../http-endpoint.js'

/**
 * Statuses a caller decodes itself; any other failure throws
 * `RequestFailure` with the engine's error code and message.
 */
export interface CollabCall {
  readonly expectedStatuses?: readonly number[]
  readonly signal?: AbortSignal
}

/**
 * The collaboration session routes, one method per route. Answers are the
 * raw responses: the session transport (`CollabHttpConnection`) and the
 * session management helpers (`createCollabSession` and the rest) decode
 * them, because they turn refusals into session outcomes and diagnostics.
 */
export class CollabRoutes implements RouteMethods<'collab'> {
  constructor(private readonly transport: RouteTransport) {}

  createSession(
    body: {
      readonly scope: string
      readonly documentId: string
      readonly snapshot: unknown
      readonly documentKind?: CollabDocumentKind
      readonly title?: string
    },
    call: CollabCall = {},
  ): Promise<Response> {
    return callRoute(this.transport, 'collab', 'createSession', {
      body,
      ...call,
    })
  }

  listSessions(scope: string, call: CollabCall = {}): Promise<Response> {
    return callRoute(this.transport, 'collab', 'listSessions', {
      query: { scope },
      ...call,
    })
  }

  getSession(sessionId: string, call: CollabCall = {}): Promise<Response> {
    return callRoute(this.transport, 'collab', 'getSession', {
      params: { sessionId },
      ...call,
    })
  }

  renameSession(
    sessionId: string,
    title: string,
    call: CollabCall = {},
  ): Promise<Response> {
    return callRoute(this.transport, 'collab', 'renameSession', {
      params: { sessionId },
      body: { title },
      ...call,
    })
  }

  closeSession(sessionId: string, call: CollabCall = {}): Promise<Response> {
    return callRoute(this.transport, 'collab', 'closeSession', {
      params: { sessionId },
      ...call,
    })
  }

  bindActor(
    sessionId: string,
    actorId: string,
    call: CollabCall = {},
  ): Promise<Response> {
    return callRoute(this.transport, 'collab', 'bindActor', {
      params: { sessionId },
      body: { actorId },
      ...call,
    })
  }

  appendOp(
    sessionId: string,
    op: CollabClientOp,
    call: CollabCall = {},
  ): Promise<Response> {
    return callRoute(this.transport, 'collab', 'appendOp', {
      params: { sessionId },
      body: op,
      ...call,
    })
  }

  opsAfter(
    sessionId: string,
    after: number,
    call: CollabCall = {},
  ): Promise<Response> {
    return callRoute(this.transport, 'collab', 'opsAfter', {
      params: { sessionId },
      query: { after: String(after) },
      ...call,
    })
  }

  getSnapshot(sessionId: string, call: CollabCall = {}): Promise<Response> {
    return callRoute(this.transport, 'collab', 'getSnapshot', {
      params: { sessionId },
      ...call,
    })
  }

  putSnapshot(
    sessionId: string,
    revision: number,
    document: WorkflowDocument,
    call: CollabCall = {},
  ): Promise<Response> {
    return callRoute(this.transport, 'collab', 'putSnapshot', {
      params: { sessionId },
      body: { revision, document },
      ...call,
    })
  }

  /** The session's event socket URL (ws or wss, following the base URL). */
  sessionEventsUrl(sessionId: string): string {
    return routeUrl(this.transport.baseUrl, 'collab', 'sessionEvents', {
      params: { sessionId },
    }).replace(/^http/, 'ws')
  }

  sessionEvents(sessionId: string, call: CollabCall = {}): Promise<Response> {
    // An ordinary HTTP request probes access before the WebSocket upgrade.
    return callRoute(this.transport, 'collab', 'sessionEvents', {
      params: { sessionId },
      ...call,
    })
  }
}
