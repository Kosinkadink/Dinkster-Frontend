import {
  callRoute,
  type RouteMethods,
  type SupervisorTransport,
} from '../http-endpoint.js'

type Read = {
  readonly signal?: AbortSignal | undefined
  /** Record a refusal's message in the Log, for a caller that shows its own text. */
  readonly logDetail?: true
}

type PackRef = { readonly root: string; readonly engine: string; readonly pack: string }

const read = (options: Read) => ({
  cache: 'no-store' as const,
  ...(options.signal === undefined ? {} : { signal: options.signal }),
  ...(options.logDetail ? { logDetail: true as const } : {}),
})

/** The installations Home knows, each named by its absolute root. */
export class InstallationsRoutes implements RouteMethods<'installations'> {
  constructor(private readonly transport: SupervisorTransport) {}

  async listInstallations<T>(options: Read = {}): Promise<T> {
    const response = await callRoute(this.transport, 'installations', 'listInstallations', read(options))
    return (await response.json()) as T
  }

  async rename(root: string, name: string): Promise<void> {
    await callRoute(this.transport, 'installations', 'rename', { body: { root, name } })
  }

  async facts<T>(root: string, options: Read = {}): Promise<T> {
    const response = await callRoute(this.transport, 'installations', 'facts', {
      query: { root },
      ...read(options),
    })
    return (await response.json()) as T
  }

  /** An installation's disk use by `root`, or the free space at a `destination`. */
  async space<T>(
    target: { readonly root: string } | { readonly destination: string },
    options: Read = {},
  ): Promise<T> {
    const response = await callRoute(this.transport, 'installations', 'space', {
      query: target,
      ...read(options),
    })
    return (await response.json()) as T
  }

  async usage<T>(root: string, options: Read = {}): Promise<T> {
    const response = await callRoute(this.transport, 'installations', 'usage', {
      query: { root },
      ...read(options),
    })
    return (await response.json()) as T
  }

  async history<T>(root: string, options: Read = {}): Promise<T> {
    const response = await callRoute(this.transport, 'installations', 'history', {
      query: { root },
      ...read(options),
    })
    return (await response.json()) as T
  }

  /** The packs of an installation's engine, with their sandbox grants. */
  async packs<T>(query: { readonly root: string; readonly engine: string }, options: Read = {}): Promise<T> {
    const response = await callRoute(this.transport, 'installations', 'packs', { query, ...read(options) })
    return (await response.json()) as T
  }

  async sandbox<T>(root: string, options: Read = {}): Promise<T> {
    const response = await callRoute(this.transport, 'installations', 'sandbox', {
      query: { root },
      ...read(options),
    })
    return (await response.json()) as T
  }

  /** The sandbox switch with whether this machine can run sandboxed packs. */
  async sandboxReadiness<T>(root: string, options: Read = {}): Promise<T> {
    const response = await callRoute(this.transport, 'installations', 'sandboxReadiness', {
      query: { root },
      ...read(options),
    })
    return (await response.json()) as T
  }

  async setSandbox(root: string, sandboxPacks: boolean): Promise<void> {
    await callRoute(this.transport, 'installations', 'setSandbox', { body: { root, sandboxPacks } })
  }

  /** A pack's internet addresses. */
  async packInternet<T>(pack: PackRef, options: Read = {}): Promise<T> {
    const response = await callRoute(this.transport, 'installations', 'packInternet', {
      query: { ...pack },
      ...read(options),
    })
    return (await response.json()) as T
  }

  async allowPackInternet(pack: PackRef, address: string): Promise<void> {
    await callRoute(this.transport, 'installations', 'allowPackInternet', {
      body: { ...pack, address },
    })
  }

  /** Remove an address; a declared DELETE carries its fields in the query. */
  async removePackInternet(pack: PackRef, address: string): Promise<void> {
    await callRoute(this.transport, 'installations', 'removePackInternet', {
      query: { ...pack, address },
    })
  }

  /** The branches and tags at a git address; a refusal is part of the answer. */
  async gitRefs<T>(address: string, options: Read = {}): Promise<T> {
    const response = await callRoute(this.transport, 'installations', 'gitRefs', {
      query: { address },
      ...read(options),
    })
    return (await response.json()) as T
  }

  /** Show the installation's folder in this machine's file manager. */
  async openFolder(root: string, options: { readonly logDetail?: true } = {}): Promise<void> {
    await callRoute(this.transport, 'installations', 'openFolder', {
      body: { root },
      ...options,
    })
  }
}
