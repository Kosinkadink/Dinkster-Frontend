/**
 * Projects: a named scope binding backend connections, open documents,
 * layout, and settings overrides. One project per window; windows for the
 * same person and project share their SharedWorker tab authority. The engine
 * library owns the project registry.
 *
 * This module holds the active-project SCOPE for this window: every piece of
 * per-project persisted state (tabs, backends, settings, layout) and every
 * cross-window rendezvous name (SharedWorker, BroadcastChannel, Web Lock)
 * is namespaced through scopedStorageKey/scopedSharedName. The default
 * project for the local person maps to the unprefixed names.
 *
 * The scope is set before each AppState construction. The shell disposes
 * the previous editor before opening another person/project scope.
 */

import { clearRecoveryStorage } from './workflow-recovery-storage.js'

export const DEFAULT_PROJECT_ID = 'default'
export const PROJECT_URL_PARAM = 'dinksterProject'

/** Created ids are `p-<random>`; 'default' is reserved for the synthesized default. */
export function validProjectId(value: unknown): value is string {
  return typeof value === 'string' && /^[a-z0-9][a-z0-9-]{0,63}$/.test(value)
}

// ---------------------------------------------------------------------------
// Active-project scope for this window.
// ---------------------------------------------------------------------------

let activeProject = DEFAULT_PROJECT_ID
let activePerson: string | undefined

/**
 * Set during bootstrap, before any AppState or SettingsRegistry
 * construction. An unknown or malformed id falls back to the default
 * project rather than stranding the window in an unreachable scope.
 */
export function initializeProjectScope(projectId: string | null | undefined, personId?: string): string {
  activeProject = validProjectId(projectId) ? projectId : DEFAULT_PROJECT_ID
  activePerson = personId === 'local' ? undefined : personId
  return activeProject
}

export function activeProjectId(): string {
  return activeProject
}

/** The project id carried by a window's URL, validated. */
export function projectIdFromSearch(search: string): string {
  const raw = new URLSearchParams(search).get(PROJECT_URL_PARAM)
  return validProjectId(raw) ? raw : DEFAULT_PROJECT_ID
}

/**
 * Person/project-scoped localStorage key. The local person's default
 * project retains the unprefixed legacy key.
 */
export function scopedStorageKey(
  baseKey: string,
  scope = { projectId: activeProject, personId: activePerson },
): string {
  const { projectId, personId } = scope
  if (personId !== undefined && personId !== 'local') {
    return `dinkster.person.${encodeURIComponent(personId)}.p.${projectId}.${baseKey.startsWith('dinkster.') ? baseKey.slice('dinkster.'.length) : baseKey}`
  }
  if (projectId === DEFAULT_PROJECT_ID) return baseKey
  return baseKey.startsWith('dinkster.')
    ? `dinkster.p.${projectId}.${baseKey.slice('dinkster.'.length)}`
    : `dinkster.p.${projectId}.${baseKey}`
}

/**
 * Project-scoped cross-window rendezvous name (SharedWorker, BroadcastChannel,
 * Web Lock). Same default-project identity rule as scopedStorageKey.
 */
export function scopedSharedName(baseName: string): string {
  if (activePerson !== undefined) return `${baseName}--person-${encodeURIComponent(activePerson)}--p-${activeProject}`
  return activeProject === DEFAULT_PROJECT_ID ? baseName : `${baseName}--p-${activeProject}`
}

/** Call after closing the editor so its final persistence cannot recreate discarded work. */
export async function clearProjectBrowserState(projectId: string, storage?: Storage): Promise<void> {
  if (!validProjectId(projectId) || projectId === DEFAULT_PROJECT_ID) return
  const local = `dinkster.p.${projectId}.`
  const matches = (key: string): boolean => key.startsWith(local) ||
    /^dinkster\.person\..+\.p\.([a-z0-9-]+)\./u.exec(key)?.[1] === projectId
  try {
    const current = storage ?? globalThis.localStorage
    if (!current) return
    const keys = Array.from({ length: current.length }, (_, index) => current.key(index))
    for (const key of keys) {
      if (key && matches(key)) current.removeItem(key)
    }
    await clearRecoveryStorage(matches, current)
  } catch {
    // Storage-blocked browsers can discard the live editor without persistent state access.
  }
}
