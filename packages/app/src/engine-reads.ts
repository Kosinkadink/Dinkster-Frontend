import type { DinksterConnection, LibraryProject } from '@dinkster/client'
import { sharedPageRead } from '@dinkster/ui'

type Entity = 'fetchRuntimeSettings' | 'fetchModelSettings' | 'fetchLibraryStorage' |
  'fetchModelProvider' | 'fetchPrincipals' | 'fetchDelegations' | 'fetchModelLicenseSettings'

/** A connection owns its project; principal changes and writes discard its prior authority. */
export function engineRead<K extends Entity>(
  connection: Pick<DinksterConnection, K> & Partial<Pick<DinksterConnection, 'principalGeneration'>>,
  method: K,
) {
  return sharedPageRead<Awaited<ReturnType<DinksterConnection[K]>>>(connection,
    JSON.stringify(['engine-entity', method, connection.principalGeneration?.get() ?? 0]),
    () => connection[method]() as Promise<Awaited<ReturnType<DinksterConnection[K]>>>)
}

/** Screens share discovery; filtering and ordering belong to their own views. */
export function engineProjectsRead(connection: Pick<DinksterConnection, 'listProjects' | 'principalGeneration'>) {
  const principal = connection.principalGeneration.get()
  return sharedPageRead(connection, JSON.stringify(['engine-projects', principal]), async (): Promise<readonly LibraryProject[]> => {
    const projects: LibraryProject[] = []
    const cursors = new Set<string>()
    let cursor: string | undefined
    do {
      if (connection.principalGeneration.get() !== principal) throw new Error('Project authority changed')
      const page = await connection.listProjects(cursor)
      if (connection.principalGeneration.get() !== principal) throw new Error('Project authority changed')
      projects.push(...page.items)
      cursor = page.cursor ?? undefined
      if (cursor !== undefined && cursors.has(cursor)) throw new Error('Project list did not advance')
      if (cursor !== undefined) cursors.add(cursor)
    } while (cursor !== undefined)
    return projects
  })
}
