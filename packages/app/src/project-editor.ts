import type { DinksterConnection } from '@dinkster/client'
import { AppState } from './app-state.js'
import { DEFAULT_PROJECT_ID, initializeProjectScope, migrateBrowserProjects, scopedStorageKey } from './projects.js'
import { sharedShellSession } from './shell-session.js'
import { prepareRecoveryStorage } from './workflow-recovery-storage.js'

export async function createAppState(): Promise<AppState> {
  const scope = scopedStorageKey('dinkster.openTabs')
  await prepareRecoveryStorage(scope)
  if (scopedStorageKey('dinkster.openTabs') !== scope) throw new Error('Project changed while opening workflow recovery')
  return new AppState()
}

export async function recoverBrowserProjectId(
  projectId: string,
  connection: DinksterConnection = sharedShellSession().connection,
): Promise<string> {
  const retired = await migrateBrowserProjects(connection)
  return retired.includes(projectId) ? DEFAULT_PROJECT_ID : projectId
}

export async function currentProjectPerson(
  connection: DinksterConnection = sharedShellSession().connection,
): Promise<string> {
  const principal = (await connection.api.identity.principals()).find((candidate) => candidate.self)
  if (principal === undefined) throw new Error('The current person could not be identified')
  return principal.principalId
}

export async function restoreProjectEditor(app: AppState): Promise<AppState> {
  try {
    if (typeof SharedWorker === 'function') await app.enableWorkspaceAuthority()
    await app.openLastProjectWorkflow()
    return app
  } catch (error) {
    app.dispose()
    throw error
  }
}

/** Resolve the person before reading any project workspace or joining its workers. */
export async function openProjectEditor(projectId: string): Promise<AppState> {
  const recovered = await recoverBrowserProjectId(projectId)
  const person = await currentProjectPerson()
  initializeProjectScope(recovered, person)
  return restoreProjectEditor(await createAppState())
}
