import { asConnectionId } from '@dinkster/core'
import { DinksterConnection } from '@dinkster/client'
import { AppState } from './app-state.js'
import { initializeProjectScope } from './projects.js'

export async function currentProjectPerson(): Promise<string> {
  const connection = new DinksterConnection({ id: asConnectionId('project-opening'), baseUrl: '', clientId: 'project-opening' })
  const principal = (await connection.fetchPrincipals()).find((candidate) => candidate.self)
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
  const person = await currentProjectPerson()
  initializeProjectScope(projectId, person)
  return restoreProjectEditor(new AppState())
}
