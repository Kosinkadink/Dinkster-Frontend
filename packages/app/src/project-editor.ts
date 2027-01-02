import { RequestFailure, type DinksterConnection } from '@dinkster/client'
import { uuidv4 } from '@dinkster/core'
import { AppState } from './app-state.js'
import { canUseHomeRecovery, initializeProjectScope, RECOVERY_SOURCE_PARAM, scopedStorageKey, workflowRecoverySlot } from './projects.js'
import { sharedShellSession } from './shell-session.js'
import { prepareRecoveryStorage, recoveryStorage, writeRecoveryStorage } from './workflow-recovery-storage.js'
import { loadPersistedTabStates, mergePersistedTabs } from './app-state-persistence.js'
import { persistenceJson } from './workflow-persistence-value.js'
import { HomeWorkflowRecovery } from './home-workflow-recovery.js'
import { engineProjectRead } from './engine-reads.js'

export async function createAppState(project?: { readonly projectId: string; readonly personId: string; readonly projectUid: string }): Promise<AppState> {
  let homeRecovery: HomeWorkflowRecovery | undefined
  if (project && canUseHomeRecovery()) {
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
    const journal = storage.getItem(`${scope}.homeJournal`)
    let restored = await homeRecovery.restore(journal, localTabs && persistenceJson(localTabs))
    const rawSource = new URLSearchParams(globalThis.location?.search).get(RECOVERY_SOURCE_PARAM)
    let source: { projectId?: unknown; personId?: unknown; slot?: unknown; bindingId?: unknown } | null = null
    try { source = rawSource === null ? null : JSON.parse(rawSource) } catch { /* An invalid hint grants no access. */ }
    if ((journal === null || (JSON.parse(journal) as { arrival?: string }).arrival !== rawSource) &&
      project && source?.projectId === project.projectId && source.personId === project.personId &&
      typeof source.slot === 'string' && source.slot.length > 0 && source.slot.length <= 256 &&
      typeof source.bindingId === 'string' && source.slot !== workflowRecoverySlot()) {
      // An occupied destination browser slot needs a different local lease.
      // Read the arriving slot through this Home and verify its original binding
      // before merging, so a same-slug replacement library cannot supply drafts.
      const arriving = await HomeWorkflowRecovery.open(project.projectId, {
        personId: project.personId, projectUid: project.projectUid, slot: source.slot,
      })
      try {
        if (arriving.bindingId === source.bindingId) {
          restored = await homeRecovery.restore(null, undefined, arriving)
        }
      } finally { arriving.dispose() }
    }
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
    if (rawSource !== null) {
      // Keep the navigation hint until the destination journal is acknowledged.
      // A crash or failed copy can retry without modifying the source journal.
      if (restored) await homeRecovery.write(persistenceJson(restored), async value => {
        await writeRecoveryStorage(storage, `${scope}.homeJournal`, JSON.stringify({ ...JSON.parse(value), arrival: rawSource }))
      })
      const url = new URL(location.href)
      url.searchParams.delete(RECOVERY_SOURCE_PARAM)
      history.replaceState(history.state, '', url)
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
