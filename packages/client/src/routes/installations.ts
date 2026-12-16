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

  /** Show the installation's folder in this machine's file manager. */
  async openFolder(root: string, options: { readonly logDetail?: true } = {}): Promise<void> {
    await callRoute(this.transport, 'installations', 'openFolder', {
      body: { root },
      ...options,
    })
  }
}
