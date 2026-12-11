/**
 * Projects: a named scope binding backend connections, open documents,
 * layout, and settings overrides. One project per window; windows for the
 * same person and project share their SharedWorker tab authority.
 *
 * Two independent concerns live here:
 *
 * 1. The engine library owns the project registry. Legacy browser descriptors
 *    in `dinkster.projects` are registered idempotently on connection, and
 *    retired only after every valid descriptor has acknowledged.
 *
 * 2. The active-project SCOPE for this window: every piece of per-project
 *    persisted state (tabs, backends, settings, layout) and every
 *    cross-window rendezvous name (SharedWorker, BroadcastChannel, Web Lock)
 *    is namespaced through scopedStorageKey/scopedSharedName. The default
 *    project for the local person maps to the UNPREFIXED legacy names, so
 *    existing local state needs no migration step.
 *
 * The scope is set before each AppState construction. The shell disposes
 * the previous editor before opening another person/project scope.
 */

import { RequestFailure, type DinksterConnection } from '@dinkster/client'
import { clearRecoveryStorage } from './workflow-recovery-storage.js'

export const DEFAULT_PROJECT_ID = 'default'
export const PROJECTS_KEY = 'dinkster.projects'
export const PROJECT_URL_PARAM = 'dinksterProject'

export interface ProjectDescriptor {
  readonly id: string
  readonly name: string
  readonly createdAt: number
}

interface ProjectsEnvelope {
  readonly v: 1
  readonly projects: readonly ProjectDescriptor[]
  /** Display-name override for the synthesized default project. */
  readonly defaultName?: string
}

const DEFAULT_PROJECT_NAME = 'Default'

/** Created ids are `p-<random>`; 'default' is reserved for the synthesized default. */
export function validProjectId(value: unknown): value is string {
  return typeof value === 'string' && /^[a-z0-9][a-z0-9-]{0,63}$/.test(value)
}

function readEnvelope(storage: Pick<Storage, 'getItem'> | undefined): ProjectsEnvelope {
  try {
    const parsed = JSON.parse(storage?.getItem(PROJECTS_KEY) ?? 'null') as Partial<ProjectsEnvelope> | null
    if (parsed?.v !== 1 || !Array.isArray(parsed.projects)) return { v: 1, projects: [] }
    return {
      v: 1,
      projects: parsed.projects.filter((p): p is ProjectDescriptor =>
        typeof p === 'object' && p !== null &&
        validProjectId((p as { id?: unknown }).id) && (p as { id: string }).id !== DEFAULT_PROJECT_ID &&
        typeof (p as { name?: unknown }).name === 'string' && (p as { name: string }).name.length > 0 &&
        Number.isFinite((p as { createdAt?: unknown }).createdAt)),
      ...(typeof parsed.defaultName === 'string' && parsed.defaultName.length > 0
        ? { defaultName: parsed.defaultName }
        : {}),
    }
  } catch {
    return { v: 1, projects: [] } // corrupt/unavailable storage never blocks startup
  }
}

/** Every project, default first. The default is synthesized, never stored. */
function legacyProjects(storage: Pick<Storage, 'getItem'> | undefined): readonly ProjectDescriptor[] {
  const envelope = readEnvelope(storage)
  return [
    { id: DEFAULT_PROJECT_ID, name: envelope.defaultName ?? DEFAULT_PROJECT_NAME, createdAt: 0 },
    ...envelope.projects,
  ]
}

/** Keep the browser registry intact until every idempotent registration acknowledges. */
export async function migrateBrowserProjects(
  connection: Pick<DinksterConnection, 'registerProject'>,
  storage: Storage | undefined = globalThis.localStorage,
  signal?: AbortSignal,
  stillCurrent: () => boolean = () => true,
): Promise<readonly string[]> {
  const original = storage?.getItem(PROJECTS_KEY)
  if (original === undefined || original === null) return []
  const retired: string[] = []
  // Unreadable envelopes remain available for recovery instead of being retired.
  const parsed: unknown = JSON.parse(original)
  if (typeof parsed !== 'object' || parsed === null ||
    (parsed as Partial<ProjectsEnvelope>).v !== 1 || !Array.isArray((parsed as Partial<ProjectsEnvelope>).projects)) {
    throw new Error('Browser project list is unreadable')
  }
  const projects = legacyProjects(storage)
  const hasUnreadableProjects = projects.length - 1 !== (parsed as ProjectsEnvelope).projects.length
  for (const project of projects) {
    signal?.throwIfAborted()
    if (!stillCurrent()) throw new Error('Project connection changed during registration')
    try {
      await connection.registerProject(project.id, project.name, { browserImport: true }, signal)
    } catch (error) {
      if (!(error instanceof RequestFailure) || error.status !== 410) throw error
      retired.push(project.id)
    }
  }
  signal?.throwIfAborted()
  if (!stillCurrent()) throw new Error('Project connection changed during registration')
  if (hasUnreadableProjects) throw new Error('Some browser projects are unreadable. The original list was kept.')
  const remaining = storage?.getItem(PROJECTS_KEY)
  // Another window may have acknowledged and retired the same source already.
  if (remaining != null && remaining !== original) {
    throw new Error('Browser project list changed during registration. Reconnect to finish.')
  }
  for (const projectId of retired) await clearProjectBrowserState(projectId, storage)
  storage?.removeItem(PROJECTS_KEY)
  return retired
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
    const original = current.getItem(PROJECTS_KEY)
    if (original) {
      const envelope = JSON.parse(original) as Partial<ProjectsEnvelope> | null
      if (envelope?.v === 1 && Array.isArray(envelope.projects)) {
        const projects = envelope.projects.filter((project) => typeof project !== 'object' || project === null || project.id !== projectId)
        if (projects.length !== envelope.projects.length) current.setItem(PROJECTS_KEY, JSON.stringify({ ...envelope, projects }))
      }
    }
    await clearRecoveryStorage(matches, current)
  } catch {
    // Storage-blocked browsers can discard the live editor without persistent state access.
  }
}
