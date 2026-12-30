import {
  templateDescriptor,
  type TemplateDescriptor,
  type TemplatePage,
} from '../dinkster-wire.js'
import {
  callRoute,
  routeUrl,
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

  blueprint(packId: string, blueprintId: string, digest?: string): Promise<Response> {
    return callRoute(this.transport, 'catalog', 'blueprint', {
      params: { packId, blueprintId },
      // Separate pack revisions and revalidate on cache misses in the app:
      // an engine mid-upgrade can still return old bytes for a new digest.
      ...(digest === undefined ? {} : { query: { digest } }),
      cache: 'no-cache',
      ignoreFailure: true,
    })
  }

  composition(): Promise<Response> {
    return callRoute(this.transport, 'catalog', 'composition', {
      ignoreFailure: true,
    })
  }

  diagnostics(): Promise<Response> {
    return callRoute(this.transport, 'catalog', 'diagnostics', {
      ignoreFailure: true,
    })
  }

  docAsset(
    packId: string,
    digest: string,
    signal?: AbortSignal,
  ): Promise<Response> {
    return callRoute(this.transport, 'catalog', 'docAsset', {
      params: { packId, digest },
      ...(signal === undefined ? {} : { signal }),
    })
  }

  docAssetUrl(packId: string, digest: string): string {
    return routeUrl(this.transport.baseUrl, 'catalog', 'docAsset', {
      params: { packId, digest },
    })
  }

  docPage(packId: string, digest: string): Promise<Response> {
    return callRoute(this.transport, 'catalog', 'docPage', {
      params: { packId, digest },
      expectedStatuses: [404],
    })
  }

  docs(
    req: {
      readonly q?: string
      readonly kind?: 'node' | 'guide'
      readonly pack?: string
      readonly id?: string
      readonly limit?: number
      readonly cursor?: string
    } = {},
  ): Promise<Response> {
    return callRoute(this.transport, 'catalog', 'docs', {
      query: {
        ...(req.q ? { q: req.q } : {}),
        ...(req.kind === undefined ? {} : { kind: req.kind }),
        ...(req.pack ? { pack: req.pack } : {}),
        ...(req.id ? { id: req.id } : {}),
        ...(req.limit === undefined ? {} : { limit: String(req.limit) }),
        ...(req.cursor === undefined ? {} : { cursor: req.cursor }),
      },
    })
  }

  async estimate(nodeType: string, schemaVersion: number, settings: Record<string, string | number | boolean>, providedInputs: Record<string, boolean>): Promise<string | null> {
    const response = await callRoute(this.transport, 'catalog', 'estimate', {
      query: { nodeType, schemaVersion: String(schemaVersion), settings: JSON.stringify(settings), providedInputs: JSON.stringify(providedInputs) },
      cache: 'no-store', redirect: 'error', ignoreFailure: true,
    })
    if (!response.ok) return null
    const body = await response.json()
    const echoes = (actual: unknown, expected: Record<string, unknown>) =>
      actual !== null && typeof actual === 'object' && !Array.isArray(actual) &&
      Object.keys(actual).length === Object.keys(expected).length &&
      Object.entries(actual).every(([key, value]) => Object.hasOwn(expected, key) && expected[key] === value)
    return body?.nodeType === nodeType && body.schemaVersion === schemaVersion &&
      echoes(body.settings, settings) && echoes(body.providedInputs, providedInputs) && body.unavailableReason === null &&
      typeof body.amountUc === 'string' && /^[1-9]\d{0,29}$/.test(body.amountUc) ? body.amountUc : null
  }

  extensionSnapshot(signal?: AbortSignal): Promise<Response> {
    return callRoute(this.transport, 'catalog', 'extensionSnapshot', {
      ...(signal === undefined ? {} : { signal }),
    })
  }

  locale(packId: string, digest: string): Promise<Response> {
    return callRoute(this.transport, 'catalog', 'locale', {
      params: { packId, digest },
      expectedStatuses: [404],
    })
  }

  packIcon(packId: string, signal?: AbortSignal): Promise<Response> {
    return callRoute(this.transport, 'catalog', 'packIcon', {
      params: { packId },
      ...(signal === undefined ? {} : { signal }),
    })
  }

  packStatic(
    packId: string,
    path: string,
    signal?: AbortSignal,
  ): Promise<Response> {
    return callRoute(this.transport, 'catalog', 'packStatic', {
      params: { packId, path },
      ...(signal === undefined ? {} : { signal }),
    })
  }

  template(packId: string, templateId: string): Promise<Response> {
    return callRoute(this.transport, 'catalog', 'template', {
      params: { packId, templateId },
      expectedStatuses: [404, 410],
    })
  }

  templateThumbnail(
    packId: string,
    templateId: string,
    signal?: AbortSignal,
  ): Promise<Response> {
    return callRoute(this.transport, 'catalog', 'templateThumbnail', {
      params: { packId, templateId },
      ...(signal === undefined ? {} : { signal }),
    })
  }

  workers(): Promise<Response> {
    return callRoute(this.transport, 'catalog', 'workers', {})
  }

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
