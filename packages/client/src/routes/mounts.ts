import type {
  FolderDeletion,
  MountDescriptor,
  MountGrantOptions,
} from '../dinkster-wire.js'
import {
  callRoute,
  routeFailure,
  type RouteMethods,
  type RouteTransport,
} from '../http-endpoint.js'

export interface MountsContext extends RouteTransport {
  readonly project: string | undefined
  invalidateMountSettings(): void
}

export interface MountEntriesRequest {
  readonly mountIds?: readonly string[]
  readonly q?: string
  readonly path?: string
  readonly recursive?: boolean
  readonly sort?: 'path' | 'name' | 'newest'
  readonly cursor?: string
  readonly limit?: number
  readonly kind?: string
  readonly accept?: readonly string[]
  readonly excludeModels?: boolean
  readonly folders?: boolean
  readonly signal?: AbortSignal
}

export interface PlaceCountRequest {
  readonly path: string
  readonly accept: readonly string[]
  readonly recursive: boolean
  readonly atMost: number
  readonly signal?: AbortSignal
}

/** Folder authority belongs to this engine and the selected project. */
export class MountsRoutes implements RouteMethods<'mounts'> {
  constructor(private readonly context: () => MountsContext) {}

  listMounts(signal: AbortSignal, ifNoneMatch?: string): Promise<Response> {
    const ctx = this.context()
    return callRoute(ctx, 'mounts', 'listMounts', {
      query:
        ctx.project && ctx.project !== 'default'
          ? { project: ctx.project }
          : {},
      signal,
      ...(ifNoneMatch === undefined
        ? {}
        : {
            headers: { 'If-None-Match': ifNoneMatch },
            expectedStatuses: [304],
          }),
    })
  }

  locations(
    options: {
      readonly digest?: string
      readonly signal?: AbortSignal
      readonly ifNoneMatch?: string
    } = {},
  ): Promise<Response> {
    const ctx = this.context()
    return callRoute(ctx, 'mounts', 'locations', {
      query:
        options.digest === undefined
          ? ctx.project && ctx.project !== 'default'
            ? { project: ctx.project }
            : {}
          : {
              digest: options.digest,
              scope: 'local',
              project: ctx.project ?? 'default',
            },
      ...(options.signal === undefined ? {} : { signal: options.signal }),
      ...(options.ifNoneMatch === undefined
        ? {}
        : {
            headers: { 'If-None-Match': options.ifNoneMatch },
            expectedStatuses: [304],
          }),
    })
  }

  batchLocations(
    digests: readonly string[],
    signal?: AbortSignal,
  ): Promise<Response> {
    const ctx = this.context()
    return callRoute(ctx, 'mounts', 'batchLocations', {
      body: { digests, scope: 'local', project: ctx.project ?? 'default' },
      ...(signal === undefined ? {} : { signal }),
      expectedStatuses: [404, 405],
    })
  }

  resolvePath(path: string, scope: string): Promise<Response> {
    const ctx = this.context()
    return callRoute(ctx, 'mounts', 'resolvePath', {
      body: { path, scope, project: ctx.project ?? 'default' },
    })
  }

  folder(mountId: string, path: string): Promise<Response> {
    const ctx = this.context()
    return callRoute(ctx, 'mounts', 'folder', {
      params: { mountId },
      query: { path, project: ctx.project ?? 'default' },
    })
  }

  private entriesQuery(
    req: MountEntriesRequest,
  ): Readonly<Record<string, string | readonly string[]>> {
    return {
      project: this.context().project ?? 'default',
      ...(req.mountIds === undefined ? {} : { mount: req.mountIds }),
      ...(req.q ? { q: req.q } : {}),
      ...(req.path === undefined ? {} : { path: req.path }),
      ...(req.recursive === undefined
        ? {}
        : { recursive: String(req.recursive) }),
      ...(req.sort === undefined ? {} : { sort: req.sort }),
      ...(req.cursor ? { cursor: req.cursor } : {}),
      ...(req.limit === undefined ? {} : { limit: String(req.limit) }),
      ...(req.kind ? { kind: req.kind } : {}),
      ...(req.accept ? { accept: req.accept } : {}),
      ...(req.excludeModels === true ? { excludeModels: 'true' } : {}),
      ...(req.folders === true ? { folders: 'true' } : {}),
    }
  }

  entries(req: MountEntriesRequest = {}): Promise<Response> {
    return callRoute(this.context(), 'mounts', 'entries', {
      query: this.entriesQuery(req),
      ...(req.signal === undefined ? {} : { signal: req.signal }),
    })
  }

  mountEntries(
    mountId: string,
    req: MountEntriesRequest = {},
  ): Promise<Response> {
    return callRoute(this.context(), 'mounts', 'mountEntries', {
      params: { mountId },
      query: this.entriesQuery(req),
      ...(req.signal === undefined ? {} : { signal: req.signal }),
    })
  }

  /** How many files of `accept` a place holds, counted no further than `atMost`. */
  placeCount(mountId: string, req: PlaceCountRequest): Promise<Response> {
    return callRoute(this.context(), 'mounts', 'placeCount', {
      params: { mountId },
      query: {
        project: this.context().project ?? 'default',
        path: req.path,
        accept: req.accept,
        recursive: String(req.recursive),
        atMost: String(req.atMost),
      },
      ...(req.signal === undefined ? {} : { signal: req.signal }),
    })
  }

  removals(signal: AbortSignal): Promise<Response> {
    return callRoute(this.context(), 'mounts', 'removals', {
      cache: 'no-store',
      signal,
    })
  }

  removal(mountId: string, signal: AbortSignal): Promise<Response> {
    return callRoute(this.context(), 'mounts', 'removal', {
      params: { mountId },
      cache: 'no-store',
      signal,
    })
  }

  async deleteFolder(
    mountId: string,
    revision: number,
    confirmation?: string,
  ): Promise<FolderDeletion> {
    const ctx = this.context()
    const res = await callRoute(ctx, 'mounts', 'deleteFolder', {
      params: { mountId },
      query: {
        revision: String(revision),
        ...(confirmation === undefined ? {} : { confirmation }),
      },
    })
    const raw = (await res.json()) as FolderDeletion | null
    if (
      !raw ||
      typeof raw.removed !== 'boolean' ||
      !Number.isSafeInteger(raw.remainingFiles) ||
      raw.remainingFiles < 0
    )
      throw new Error('Malformed folder deletion result')
    ctx.invalidateMountSettings()
    return raw
  }

  async forgetFolder(
    mountId: string,
    revision: number,
    location?: string,
  ): Promise<FolderDeletion> {
    const ctx = this.context()
    await callRoute(ctx, 'mounts', 'forgetFolder', {
      params: { mountId },
      body: { revision, ...(location === undefined ? {} : { location }) },
    })
    ctx.invalidateMountSettings()
    return { removed: true, remainingFiles: 0 }
  }

  /** Omitted inputMount keeps the folder used for this project's imported files. */
  async project(
    mounts: readonly string[],
    outputMount: string | null,
    inputMount?: string,
  ): Promise<void> {
    const ctx = this.context()
    await callRoute(ctx, 'mounts', 'project', {
      params: { project: ctx.project ?? 'default' },
      body: {
        mounts,
        outputMount,
        ...(inputMount === undefined ? {} : { inputMount }),
      },
    })
    ctx.invalidateMountSettings()
  }

  async output(id: string): Promise<void> {
    const ctx = this.context()
    await callRoute(ctx, 'mounts', 'output', { body: { id } })
    ctx.invalidateMountSettings()
  }

  async retry(mountId: string): Promise<void> {
    const ctx = this.context()
    await callRoute(ctx, 'mounts', 'retry', { params: { mountId } })
    ctx.invalidateMountSettings()
  }

  async add(
    id: string,
    path: string,
    mode: 'read' | 'readwrite' = 'read',
    options: MountGrantOptions = {},
  ): Promise<MountDescriptor> {
    const ctx = this.context()
    const res = await callRoute(ctx, 'mounts', 'add', {
      body: {
        id,
        path,
        mode,
        ...(ctx.project === undefined ? {} : { project: ctx.project }),
        ...options,
      },
    })
    const value = (await res.json()) as Record<string, unknown>
    if (
      typeof value['id'] !== 'string' ||
      (value['mode'] !== 'read' && value['mode'] !== 'readwrite') ||
      typeof value['state'] !== 'string'
    )
      throw routeFailure('mounts', 'add', undefined, 'malformed response')
    ctx.invalidateMountSettings()
    return value as unknown as MountDescriptor
  }

  async access(
    mountId: string,
    mode: 'read' | 'readwrite',
    revision: string,
  ): Promise<void> {
    const ctx = this.context()
    await callRoute(ctx, 'mounts', 'access', {
      params: { mountId },
      query: { project: ctx.project ?? 'default' },
      body: { mode, revision },
    })
    ctx.invalidateMountSettings()
  }

  async remove(mountId: string): Promise<void> {
    const ctx = this.context()
    await callRoute(ctx, 'mounts', 'remove', { params: { mountId } })
    ctx.invalidateMountSettings()
  }
}
