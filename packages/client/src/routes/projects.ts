import type { ProjectCreation, ProjectRemoval } from '../dinkster-wire.js'
import {
  callRoute,
  type RouteMethods,
  type RouteTransport,
} from '../http-endpoint.js'

/** Project discovery, revision-guarded writes, and project-scoped library reads. */
export class ProjectsRoutes implements RouteMethods<'projects'> {
  constructor(private readonly transport: RouteTransport) {}

  listProjects(cursor?: string, signal?: AbortSignal): Promise<Response> {
    return callRoute(this.transport, 'projects', 'listProjects', {
      query: { limit: '100', ...(cursor === undefined ? {} : { cursor }) },
      cache: 'no-store',
      ...(signal === undefined ? {} : { signal }),
    })
  }

  register(
    id: string,
    name: string,
    creation: ProjectCreation,
    signal?: AbortSignal,
  ): Promise<Response> {
    return callRoute(this.transport, 'projects', 'register', {
      body: { id, name, ...creation },
      expectedStatuses: [503],
      ...(signal === undefined ? {} : { signal }),
    })
  }

  getProject(project: string, signal?: AbortSignal): Promise<Response> {
    return callRoute(this.transport, 'projects', 'getProject', {
      params: { project },
      cache: 'no-store',
      ...(signal === undefined ? {} : { signal }),
    })
  }

  patch(
    project: string,
    revision: number,
    patch: Readonly<Record<string, unknown>>,
    signal?: AbortSignal,
  ): Promise<Response> {
    return callRoute(this.transport, 'projects', 'patch', {
      params: { project },
      body: { revision, patch },
      expectedStatuses: [409],
      ...(signal === undefined ? {} : { signal }),
    })
  }

  delete(
    project: string,
    revision: number,
    folders?: Pick<ProjectRemoval, 'folderRevision' | 'projectFoldersRevision'>,
    signal?: AbortSignal,
  ): Promise<Response> {
    return callRoute(this.transport, 'projects', 'delete', {
      params: { project },
      body: {
        revision,
        ...(folders === undefined
          ? {}
          : {
              deleteFolders: true,
              folderRevision: folders.folderRevision,
              projectFoldersRevision: folders.projectFoldersRevision,
            }),
      },
      expectedStatuses: [409],
      ...(signal === undefined ? {} : { signal }),
    })
  }

  needs(project: string, signal?: AbortSignal): Promise<Response> {
    return callRoute(this.transport, 'projects', 'needs', {
      params: { project },
      cache: 'no-store',
      ...(signal === undefined ? {} : { signal }),
    })
  }

  usage(project: string, signal?: AbortSignal): Promise<Response> {
    return callRoute(this.transport, 'projects', 'usage', {
      params: { project },
      cache: 'no-store',
      ...(signal === undefined ? {} : { signal }),
    })
  }

  removal(project: string, signal?: AbortSignal): Promise<Response> {
    return callRoute(this.transport, 'projects', 'removal', {
      params: { project },
      cache: 'no-store',
      ...(signal === undefined ? {} : { signal }),
    })
  }

  opened(project: string): Promise<Response> {
    return callRoute(this.transport, 'projects', 'opened', {
      params: { project },
      keepalive: true,
      ignoreFailure: true,
    })
  }

  outputs(
    project: string,
    options: {
      readonly limit?: number
      readonly cursor?: string
      readonly signal?: AbortSignal
    } = {},
  ): Promise<Response> {
    return callRoute(this.transport, 'projects', 'outputs', {
      params: { project },
      query: {
        ...(options.limit === undefined
          ? {}
          : { limit: String(options.limit) }),
        ...(options.cursor === undefined ? {} : { cursor: options.cursor }),
      },
      cache: 'no-store',
      ...(options.signal === undefined ? {} : { signal: options.signal }),
    })
  }
}
