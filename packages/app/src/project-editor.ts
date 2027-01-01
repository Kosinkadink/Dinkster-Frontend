import { RequestFailure, type DinksterConnection } from '@dinkster/client'
import { uuidv4 } from '@dinkster/core'
import { AppState } from './app-state.js'
import { initializeProjectScope, scopedStorageKey, workflowRecoverySlot } from './projects.js'
import { sharedShellSession } from './shell-session.js'
import { prepareRecoveryStorage, recoveryStorage, writeRecoveryStorage } from './workflow-recovery-storage.js'
import { loadPersistedTabStates, mergePersistedTabs } from './app-state-persistence.js'
import { persistenceJson } from './workflow-persistence-value.js'
import { HomeWorkflowRecovery } from './home-workflow-recovery.js'
import { engineProjectRead } from './engine-reads.js'

export async function createAppState(project?: { readonly projectId: string; readonly personId: string; readonly projectUid: string }): Promise<AppState> {
  let homeRecovery: HomeWorkflowRecovery | undefined
  if (project) {
    try {
      homeRecovery = await HomeWorkflowRecovery.open(project.projectId, {
        personId: project.personId, projectUid: project.projectUid, slot: workflowRecoverySlot(),
      })
      initializeProjectScope(project.projectId, project.personId, homeRecovery.bindingId)
    } catch (error) {
      // Old or remote Home cannot receive drafts. Same-origin local recovery
      // still opens; a dirty cross-origin departure will be refused.
      if (!(error instanceof RequestFailure) || (error.status !== 403 && error.status !== 404)) throw error
    }
  }
  const scope = scopedStorageKey('dinkster.openTabs')
  await prepareRecoveryStorage(scope)
  if (scopedStorageKey('dinkster.openTabs') !== scope) throw new Error('Project changed while opening workflow recovery')
  if (homeRecovery) {
    const storage = recoveryStorage(scope)
    if (!storage) throw new Error('Workflow recovery storage is unavailable')
    const local = loadPersistedTabStates()
    const localTabs = mergePersistedTabs(local.states, local.documentCandidates)
    const restored = await homeRecovery.restore(storage.getItem(`${scope}.homeJournal`), localTabs && persistenceJson(localTabs))
    if (restored) {
      // Archive admitted sources before replacing membership. A refused or
      // interrupted restore leaves both the source and Home journal recoverable.
      const sources = Array.from({ length: storage.length }, (_, index) => storage.key(index))
        .filter((key): key is string => key !== null && !key.startsWith(`${scope}.homeSource.`))
        .map(key => [key, storage.getItem(key)])
      if (sources.length) await writeRecoveryStorage(storage, `${scope}.homeSource.${uuidv4()}`, JSON.stringify(sources))
      await writeRecoveryStorage(storage, scope, persistenceJson(restored))
      for (const candidate of [...local.candidates, ...local.documentCandidates]) storage.removeItem(candidate.key)
    }
  }
  return new AppState(homeRecovery ? { homeRecovery } : undefined)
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
    app.startHomeRecovery()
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
  const project = await engineProjectRead(sharedShellSession().connection, projectId)()
  return restoreProjectEditor(await createAppState(project.uid ? { projectId, personId: person, projectUid: project.uid } : undefined))
}
