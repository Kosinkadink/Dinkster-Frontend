import {
  adoptedImageDocument,
  IMAGE_DOCUMENT_MEDIA_TYPE,
  type AdoptedImageDocument,
} from '../dinkster-wire.js'
import {
  callRoute,
  routeFailure,
  routeUrl,
  type RouteMethods,
  type RouteTransport,
} from '../http-endpoint.js'
import { ENGINE_ROUTES } from '../http-routes.generated.js'
import type { FetchLike } from '../connection-contract.js'

interface AssetReadOptions {
  readonly signal?: AbortSignal
  readonly cache?: RequestCache
  readonly redirect?: RequestRedirect
  readonly head?: true
  readonly headers?: Readonly<Record<string, string>>
  readonly ignoreFailure?: true
  readonly expectedStatuses?: readonly number[]
  readonly query?: {
    readonly scope?: string | readonly string[]
    readonly edits?: string | readonly string[]
    readonly frame?: string | readonly string[]
    readonly size?: string | readonly string[]
  }
}

interface AssetUploadOptions {
  readonly query?: {
    readonly scope?: string
    readonly name?: string
    readonly kind?: string
    readonly project?: string
    readonly mount?: string
    readonly folder?: string
  }
  readonly headers?: Readonly<Record<string, string>>
  readonly signal?: AbortSignal
}

/** Browser resources use the same declared paths as signed-in reads. */
export function assetUrl(baseUrl: string, digest: string): string {
  return routeUrl(baseUrl, 'assets', 'bytes', { params: { digest } })
}

export function assetPreviewUrl(baseUrl: string, digest: string): string {
  return routeUrl(baseUrl, 'assets', 'preview', { params: { digest } })
}

type AssetRendition = 'bytes' | 'preview' | 'thumbnail' | 'video'

/** Recover resource identity from a URL already handed to a media consumer. */
function assetLocation(url: string):
  | {
      baseUrl: string
      digest: string
      rendition: AssetRendition
      query: Record<string, string[]>
    }
  | undefined {
  const resource = url.split('#', 1)[0]!
  const question = resource.indexOf('?')
  const path = question < 0 ? resource : resource.slice(0, question)
  const search = question < 0 ? '' : resource.slice(question + 1)
  for (const rendition of ['bytes', 'preview', 'thumbnail', 'video'] as const) {
    const [prefix = '', suffix = ''] =
      ENGINE_ROUTES.assets[rendition].path.split('{digest}')
    const start = path.lastIndexOf(prefix)
    if (start < 0 || !path.endsWith(suffix)) continue
    const encoded = path.slice(
      start + prefix.length,
      suffix === '' ? undefined : -suffix.length,
    )
    if (encoded === '' || encoded.includes('/')) continue
    const query = new Map<string, string[]>()
    new URLSearchParams(search).forEach((value, key) => {
      const values = query.get(key) ?? []
      values.push(value)
      query.set(key, values)
    })
    return {
      baseUrl: path.slice(0, start),
      digest: decodeURIComponent(encoded),
      rendition,
      query: Object.fromEntries(query),
    }
  }
  return undefined
}

/** Derive browser renditions from a canonical asset URL without spelling paths in views. */
export function assetRenditionUrl(
  source: string,
  rendition: Exclude<AssetRendition, 'bytes'>,
  query: { readonly edits?: string; readonly frame?: string; readonly playback?: string } = {},
): string {
  const location = assetLocation(source)
  if (location === undefined) {
    const suffix = ENGINE_ROUTES.assets[rendition].path.split('{digest}')[1]!
    const search = new URLSearchParams(query).toString()
    return `${source}${suffix}${search === '' ? '' : `?${search}`}`
  }
  const fragment = source.indexOf('#')
  return routeUrl(location.baseUrl, 'assets', rendition, {
    params: { digest: location.digest },
    query: { ...location.query, ...query },
  }) + (fragment < 0 ? '' : source.slice(fragment))
}

// A fragment stays in the browser. Identical URLs on two connections can
// have different credentials and independent revocation lifetimes.
const grants = new Map<string, WeakRef<AbortSignal>>()
const transports = new WeakMap<AbortSignal, FetchLike>()
const retired = new FinalizationRegistry<string>(url => grants.delete(url))

function protectedReader(grant: AbortSignal, fetchFn: FetchLike): FetchLike {
  return async (url, init) => {
    const signal = init?.signal ? AbortSignal.any([grant, init.signal]) : grant
    signal.throwIfAborted()
    const response = await fetchFn(url, { ...init, signal })
    signal.throwIfAborted()
    if (response.status === 204 || !response.body || !response.ok || response.redirected) return response
    // Custom transports may ignore cancellation after delivering headers.
    const body = response.body.pipeThrough(new TransformStream(), { signal })
    return new Response(body, response)
  }
}

export function bindAsset(canonical: string, key: string, signal: AbortSignal, fetchFn?: FetchLike) {
  const url = `${canonical}#${key}`
  grants.set(url, new WeakRef(signal))
  retired.register(signal, url, signal)
  signal.addEventListener('abort', () => {
    grants.delete(url)
    retired.unregister(signal)
  }, { once: true })
  const transport = fetchFn && protectedReader(signal, (target, init) => {
    const location = assetLocation(target)
    if (!location || assetUrl(location.baseUrl, location.digest) !== canonical) throw new Error('Unexpected asset')
    return fetchFn(target, init)
  })
  if (transport) transports.set(signal, transport)
  return { url, transport }
}

/** Generic media readers still use the area client for declared asset resources. */
export function requestAssetUrl(
  url: string,
  init: Parameters<FetchLike>[1],
  fetchFn: FetchLike,
): Promise<Response> | undefined {
  if (
    init?.method !== undefined &&
    init.method !== 'GET' &&
    init.method !== 'HEAD'
  )
    return undefined
  const location = assetLocation(url)
  if (location === undefined) return undefined
  const key = url.split('#')[1]
  if (key?.startsWith('asset:') || /^blake3:[0-9a-f]{64}$/.test(location.digest)) {
    const grant = grants.get(`${assetUrl(location.baseUrl, location.digest)}#${key}`)?.deref()
    if (!grant) return Promise.reject(AbortSignal.abort().reason)
    fetchFn = transports.get(grant) ?? protectedReader(grant, fetchFn)
  }
  const headers: Record<string, string> = {}
  new Headers(init?.headers).forEach((value, key) => {
    headers[key] = value
  })
  return new AssetsRoutes({ baseUrl: location.baseUrl, fetchFn })[
    location.rendition
  ](location.digest, {
    query: location.query,
    ignoreFailure: true,
    ...(init?.headers === undefined ? {} : { headers }),
    ...(init?.signal == null ? {} : { signal: init.signal }),
    ...(init?.cache === undefined ? {} : { cache: init.cache }),
    ...(init?.redirect === undefined ? {} : { redirect: init.redirect }),
    expectedStatuses: init?.expectedStatuses ?? [],
    ...(init?.method === 'HEAD' ? { head: true } : {}),
  })
}

export class AssetsRoutes implements RouteMethods<'assets'> {
  constructor(private readonly transport: RouteTransport) {}

  async access(digests: readonly string[], signal: AbortSignal): Promise<Set<string>> {
    digests = digests.filter(d => /^blake3:[0-9a-f]{64}$/.test(d))
    if (!digests.length) return new Set()
    const response = await callRoute(this.transport, 'assets', 'access', {
      body: { scope: 'local', digests }, signal,
    })
    const payload = await response.json() as { assets?: unknown }
    const remaining = new Set(digests)
    const allowed = new Set<string>()
    if (!Array.isArray(payload.assets)) throw new Error('Missing asset access results')
    for (const row of payload.assets) {
      if (!remaining.delete(row?.digest)) throw new Error('Unexpected asset access result')
      if (['available', 'pending', 'scanning', 'unavailable'].includes(row.status)) allowed.add(row.digest)
      else if (row.status !== 'denied') throw new Error('Unknown asset access status')
    }
    if (remaining.size) throw new Error('Incomplete asset access results')
    return allowed
  }

  availability(
    digests: readonly string[],
    scope: string,
    signal?: AbortSignal,
  ): Promise<Response> {
    return callRoute(this.transport, 'assets', 'availability', {
      query: { scope, digest: digests },
      ...(signal === undefined ? {} : { signal }),
    })
  }

  bytes(digest: string, options: AssetReadOptions = {}): Promise<Response> {
    return callRoute(this.transport, 'assets', 'bytes', {
      params: { digest },
      ...options,
      expectedStatuses: options.expectedStatuses ?? [404, 410],
    })
  }

  catalog(options: {
    readonly scope: string
    readonly project: string
    readonly q?: string
    readonly kind?: string
    readonly origin?: string
    readonly since?: number
    readonly until?: number
    readonly limit?: number
    readonly cursor?: string
    readonly signal?: AbortSignal
  }): Promise<Response> {
    const query: Record<string, string> = {
      scope: options.scope,
      project: options.project,
    }
    for (const field of [
      'q',
      'kind',
      'origin',
      'since',
      'until',
      'limit',
      'cursor',
    ] as const) {
      if (options[field] !== undefined) query[field] = String(options[field])
    }
    return callRoute(this.transport, 'assets', 'catalog', {
      query,
      ...(options.signal === undefined ? {} : { signal: options.signal }),
    })
  }

  dependencies(digest: string, signal?: AbortSignal): Promise<Response> {
    return callRoute(this.transport, 'assets', 'dependencies', {
      params: { digest },
      ...(signal === undefined ? {} : { signal }),
      expectedStatuses: [404, 410],
    })
  }

  local(binding: string, signal?: AbortSignal): Promise<Response> {
    return callRoute(this.transport, 'assets', 'local', {
      params: { binding },
      cache: 'no-store',
      ...(signal === undefined ? {} : { signal }),
      expectedStatuses: [404],
    })
  }

  metadata(digest: string, options: AssetReadOptions = {}): Promise<Response> {
    return callRoute(this.transport, 'assets', 'metadata', {
      params: { digest },
      ...options,
      expectedStatuses: [404, 415, 501],
    })
  }

  modelOutputProfile(
    digest: string,
    revision: string,
    signal: AbortSignal,
  ): Promise<Response> {
    return callRoute(this.transport, 'assets', 'modelOutputProfile', {
      query: { digest, revision },
      signal,
      ignoreFailure: true,
    })
  }

  preview(digest: string, options: AssetReadOptions = {}): Promise<Response> {
    return callRoute(this.transport, 'assets', 'preview', {
      params: { digest },
      ...options,
    })
  }

  render(
    digest: string,
    body: { readonly selector: string; readonly profile: string },
    scope: string,
    signal?: AbortSignal,
  ): Promise<Response> {
    return callRoute(this.transport, 'assets', 'render', {
      params: { digest },
      body,
      query: { scope },
      ...(signal === undefined ? {} : { signal }),
    })
  }

  selections(
    kind: string,
    project?: string,
    signal?: AbortSignal,
  ): Promise<Response> {
    return callRoute(this.transport, 'assets', 'selections', {
      query: { kind, ...(project === undefined ? {} : { project }) },
      ...(signal === undefined ? {} : { signal }),
    })
  }

  thumbnail(digest: string, options: AssetReadOptions = {}): Promise<Response> {
    return callRoute(this.transport, 'assets', 'thumbnail', {
      params: { digest },
      ...options,
    })
  }

  upload(
    bytes: Blob | ArrayBuffer | Uint8Array | string,
    options: AssetUploadOptions = {},
  ): Promise<Response> {
    return callRoute(this.transport, 'assets', 'upload', {
      rawBody: bytes as BodyInit,
      ...options,
    })
  }

  uploadLatent(file: File, options: AssetUploadOptions): Promise<Response> {
    return callRoute(this.transport, 'assets', 'uploadLatent', {
      rawBody: file,
      ...options,
    })
  }

  uploadLimits(signal?: AbortSignal): Promise<Response> {
    return callRoute(this.transport, 'assets', 'uploadLimits', {
      ...(signal === undefined ? {} : { signal }),
    })
  }

  uploadMedia(file: File, options: AssetUploadOptions): Promise<Response> {
    return callRoute(this.transport, 'assets', 'uploadMedia', {
      rawBody: file,
      ...options,
    })
  }

  video(digest: string, options: AssetReadOptions = {}): Promise<Response> {
    return callRoute(this.transport, 'assets', 'video', {
      params: { digest },
      ...options,
    })
  }

  async uploadImageDocument(
    bytes: Blob | ArrayBuffer | Uint8Array | string,
    options: {
      readonly scope: string
      readonly expectedDigest?: string
      readonly signal?: AbortSignal
    },
  ): Promise<AdoptedImageDocument> {
    const res = await callRoute(
      this.transport,
      'assets',
      'uploadImageDocument',
      {
        query: { scope: options.scope },
        headers: {
          'Content-Type': IMAGE_DOCUMENT_MEDIA_TYPE,
          ...(options.expectedDigest === undefined
            ? {}
            : { 'X-Dinkster-Digest': options.expectedDigest }),
        },
        rawBody: bytes as BodyInit,
        ...(options.signal === undefined ? {} : { signal: options.signal }),
      },
    )
    const adopted = adoptedImageDocument(await res.json())
    if (
      adopted === undefined ||
      (options.expectedDigest !== undefined &&
        adopted.digest !== options.expectedDigest)
    )
      throw routeFailure(
        'assets',
        'uploadImageDocument',
        res.status,
        'Malformed response.',
      )
    return adopted
  }
}
