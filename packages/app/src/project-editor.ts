import { asConnectionId } from '@dinkster/core'
import { DinksterConnection } from '@dinkster/client'
import { AppState } from './app-state.js'
import { initializeProjectScope } from './projects.js'

/** Resolve the person before reading any project workspace or joining its workers. */
export async function openProjectEditor(projectId: string): Promise<AppState> {
  const connection = new DinksterConnection({ id: asConnectionId('project-opening'), baseUrl: '', clientId: 'project-opening' })
  const principal = (await connection.fetchPrincipals()).find((candidate) => candidate.self)
  if (principal === undefined) throw new Error('The current person could not be identified')
  initializeProjectScope(projectId, principal.principalId)
  const app = new AppState()
  try {
    if (typeof SharedWorker === 'function') await app.enableWorkspaceAuthority()
    await app.openLastProjectWorkflow()
    return app
  } catch (error) {
    app.dispose()
    throw error
  }
}
