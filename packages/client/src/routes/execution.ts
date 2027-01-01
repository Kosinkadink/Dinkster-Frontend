import type { Json } from '@dinkster/core'
import {
  callRoute,
  routeUrl,
  type RouteMethods,
  type RouteTransport,
} from '../http-endpoint.js'

export interface ExecutionValueQuery extends Readonly<Record<string, string>> {
  readonly clientId: string
  readonly jobId: string
  readonly nodeId: string
  readonly outputId: string
}

/** Admission, retained jobs and values, event delivery, and persistent run history. */
export class ExecutionRoutes implements RouteMethods<'execution'> {
  constructor(private readonly transport: RouteTransport) {}

  checkWorkflow(body: Parameters<ExecutionRoutes['submit']>[0]): Promise<Response> {
    return callRoute(this.transport, 'execution', 'checkWorkflow', { body })
  }

  submitProject(body: Parameters<ExecutionRoutes['submit']>[0]): Promise<Response> {
    return callRoute(this.transport, 'execution', 'submitProject', { body, signal: AbortSignal.timeout(30_000) })
  }

  runBrowser(): Promise<Response> {
    return callRoute(this.transport, 'execution', 'runBrowser', { redirect: 'error' })
  }

  confirmRun(tab: string, challenge: string): Promise<Response> {
    return callRoute(this.transport, 'execution', 'confirmRun', {
      body: { challenge }, headers: { 'X-Dinkster-Run-Tab': tab }, redirect: 'error',
    })
  }

  submit(body: {
    readonly clientId: string
    readonly jobId: string
    readonly targets: readonly string[]
    readonly graph: Json
    readonly [field: string]: unknown
  }, tab?: string): Promise<Response> {
    return callRoute(this.transport, 'execution', 'submit', {
      body,
      signal: AbortSignal.timeout(30_000),
      ...(tab === undefined ? {} : { headers: { 'X-Dinkster-Run-Tab': tab }, redirect: 'error' }),
    })
  }

  job(clientId: string, jobId: string, signal?: AbortSignal): Promise<Response> {
    return callRoute(this.transport, 'execution', 'job', {
      params: { clientId, jobId },
      ...(signal ? { signal } : {}),
      expectedStatuses: [404, 410],
    })
  }

  jobByRef(jobRef: string): Promise<Response> {
    return callRoute(this.transport, 'execution', 'jobByRef', {
      params: { jobRef },
      expectedStatuses: [404, 410],
    })
  }

  cancel(
    clientId: string,
    jobId: string,
    signal: AbortSignal,
    tab?: string,
  ): Promise<Response> {
    return callRoute(this.transport, 'execution', 'cancel', {
      params: { clientId, jobId },
      ...(tab === undefined ? {} : {
        headers: { 'X-Dinkster-Run-Tab': tab }, redirect: 'error', keepalive: true, expectedStatuses: [409, 410],
      }),
      signal,
    })
  }

  streamUrl(clientId: string): string {
    return routeUrl(this.transport.baseUrl, 'execution', 'stream', {
      query: { clientId },
    })
  }

  stream(clientId: string): Promise<Response> {
    // An ordinary HTTP request probes authorization before the WebSocket upgrade.
    return callRoute(this.transport, 'execution', 'stream', {
      query: { clientId },
      expectedStatuses: [400],
    })
  }

  valueUrl(query: ExecutionValueQuery): string {
    return routeUrl(this.transport.baseUrl, 'execution', 'value', { query })
  }

  value(
    query: ExecutionValueQuery,
    options: {
      readonly cache?: RequestCache
      readonly signal?: AbortSignal
      readonly headers?: Readonly<Record<string, string>>
    } = {},
  ): Promise<Response> {
    return callRoute(this.transport, 'execution', 'value', {
      query,
      ...options,
    })
  }

  history(req: {
    readonly scope: string
    readonly clientId?: string
    readonly project?: string
    readonly workflowLineage?: string
    readonly sourceDocument?: string
    readonly state?: string
    readonly limit?: number
    readonly cursor?: string
  }): Promise<Response> {
    const query: Record<string, string> = { scope: req.scope }
    if (req.clientId !== undefined) query['clientId'] = req.clientId
    if (req.project !== undefined) query['project'] = req.project
    if (req.workflowLineage !== undefined) query['workflowLineage'] = req.workflowLineage
    if (req.sourceDocument !== undefined)
      query['sourceDocument'] = req.sourceDocument
    if (req.state !== undefined) query['state'] = req.state
    if (req.limit !== undefined) query['limit'] = String(req.limit)
    if (req.cursor !== undefined) query['cursor'] = req.cursor
    return callRoute(this.transport, 'execution', 'history', { query })
  }

  historyRecord(runId: string, scope: string): Promise<Response> {
    return callRoute(this.transport, 'execution', 'historyRecord', {
      params: { runId },
      query: { scope },
      expectedStatuses: [404, 410],
    })
  }

  deleteHistoryRecord(runId: string, scope: string): Promise<Response> {
    return callRoute(this.transport, 'execution', 'deleteHistoryRecord', {
      params: { runId },
      query: { scope },
      expectedStatuses: [404],
    })
  }

  clearHistory(req: {
    readonly scope: string
    readonly clientId?: string
    readonly sourceDocument?: string
    readonly state?: string
    readonly before?: number
  }): Promise<Response> {
    const query: Record<string, string> = { scope: req.scope }
    if (req.clientId !== undefined) query['clientId'] = req.clientId
    if (req.sourceDocument !== undefined)
      query['sourceDocument'] = req.sourceDocument
    if (req.state !== undefined) query['state'] = req.state
    if (req.before !== undefined) query['before'] = String(req.before)
    return callRoute(this.transport, 'execution', 'clearHistory', { query })
  }

  journal(
    runId: string,
    scope: string,
    after: number,
    limit: number,
  ): Promise<Response> {
    return callRoute(this.transport, 'execution', 'journal', {
      params: { runId },
      query: { scope, after: String(after), limit: String(limit) },
      expectedStatuses: [404],
    })
  }
}
