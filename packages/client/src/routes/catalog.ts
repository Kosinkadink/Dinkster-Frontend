import {
  templateDescriptor,
  type TemplateDescriptor,
  type TemplatePage,
} from '../dinkster-wire.js'
import {
  callRoute,
  type RouteMethods,
  type RouteTransport,
} from '../http-endpoint.js'

export interface TemplatesRequest {
  readonly q?: string
  readonly tag?: string
  readonly pack?: string
  readonly limit?: number
  readonly cursor?: string
}

/** Catalog reads; the registry and scoped choice readers retain their caches and decoders. */
export class CatalogRoutes implements RouteMethods<'catalog'> {
  constructor(private readonly transport: RouteTransport) {}

  nodes(
    options: {
      readonly project?: string
      readonly signal?: AbortSignal
      readonly headers?: Readonly<Record<string, string>>
    } = {},
  ): Promise<Response> {
    return callRoute(this.transport, 'catalog', 'nodes', {
      ...(options.project === undefined
        ? {}
        : { query: { project: options.project } }),
      ...(options.signal === undefined ? {} : { signal: options.signal }),
      ...(options.headers === undefined ? {} : { headers: options.headers }),
      // The registry handles revalidation and the supervisor's starting gate.
      expectedStatuses: [304, 503],
    })
  }

  replacements(hash: string): Promise<Response> {
    return callRoute(this.transport, 'catalog', 'replacements', {
      params: { hash },
    })
  }

  choices(choiceId: string, signal: AbortSignal): Promise<Response> {
    return callRoute(this.transport, 'catalog', 'choices', {
      params: { choiceId },
      redirect: 'error',
      signal,
      // The scoped reader needs Retry-After before deciding whether to retry.
      expectedStatuses: [408, 429, 500, 502, 503, 504],
    })
  }

  async templates(req: TemplatesRequest = {}): Promise<TemplatePage> {
    const res = await callRoute(this.transport, 'catalog', 'templates', {
      query: {
        ...(req.q ? { q: req.q } : {}),
        ...(req.tag ? { tag: req.tag } : {}),
        ...(req.pack ? { pack: req.pack } : {}),
        ...(req.limit === undefined ? {} : { limit: String(req.limit) }),
        ...(req.cursor === undefined ? {} : { cursor: req.cursor }),
      },
    })
    const payload = (await res.json()) as {
      templates?: unknown
      cursor?: unknown
    }
    return {
      templates: Array.isArray(payload.templates)
        ? payload.templates
            .map(templateDescriptor)
            .filter((v): v is TemplateDescriptor => v !== undefined)
        : [],
      ...(typeof payload.cursor === 'string' ? { cursor: payload.cursor } : {}),
    }
  }
}
