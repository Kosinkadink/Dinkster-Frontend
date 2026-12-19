/**
 * Projects: a named scope binding backend connections, open documents,
 * layout, and settings overrides. Desktop windows for the same person and
 * project share a tab authority. Browser opens have independent journals. The engine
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
import { recoveryTransaction } from './workflow-recovery-database.js'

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
let browserSlot = 0
let workspaceId = 'primary'
let releaseSlot: (() => void) | undefined

/** HTTP origins may lack Web Locks. Serialize claims in the recovery database;
 * pagehide cannot wait for a transaction, so return the token synchronously. */
async function claimBrowserSlot(key: string, slot: number): Promise<boolean> {
  const name = `${key}.${slot}`
  if (navigator.locks) {
    return new Promise<boolean>((resolve, reject) => {
      void navigator.locks.request(name, { ifAvailable: true }, lock => {
        resolve(lock !== null)
        if (lock) return new Promise<void>(release => { releaseSlot = release })
        return undefined
      }).catch(reject)
    })
  }
  const token = crypto.getRandomValues(new Uint32Array(4)).join('-')
  const returned = localStorage.getItem(name)
  const acquired = await recoveryTransaction('readwrite', store => {
    const claim = [key, String(slot)]
    const read = store.get(claim)
    let available = false
    read.onsuccess = () => {
      available = read.result === undefined || read.result === returned
      if (available) store.put(token, claim)
    }
    return () => available
  })
  if (acquired) {
    const release = () => {
      window.removeEventListener('pagehide', hide)
      localStorage.setItem(name, token)
    }
    const hide = (event: PageTransitionEvent) => { if (!event.persisted) release() }
    window.addEventListener('pagehide', hide)
    releaseSlot = release
  }
  return acquired
}

/** A duplicate tab can inherit sessionStorage. Lease the slot before using its journal. */
export async function initializeWorkspace(projectId: string, id?: string): Promise<void> {
  if (id) {
    workspaceId = id
    return
  }
  releaseSlot?.()
  releaseSlot = undefined
  const key = scopedStorageKey('dinkster.browserSlot', { projectId, personId: undefined })
  let preferred = 0
  try { preferred = Number(sessionStorage.getItem(key)) } catch { /* storage disabled */ }
  for (let index = -1; ; index++) {
    let slot = index === -1 ? preferred : index
    if (!Number.isSafeInteger(slot) || slot < 0 || (index >= 0 && index === preferred)) continue
    try {
      if (!await claimBrowserSlot(key, slot)) continue
    } catch {
      // With no usable lease store, never write another editor's recovery data.
      slot = crypto.getRandomValues(new Uint32Array(1))[0]! + 1
    }
    browserSlot = slot
    workspaceId = slot ? `browser-${slot}` : 'primary'
    if (slot) {
      // The project deletion warning must include drafts from closed editors too.
      try { localStorage.setItem(`${key}.journal.${slot}`, '1') } catch { /* storage disabled */ }
    }
    try { sessionStorage.setItem(key, String(slot)) } catch { /* storage disabled */ }
    return
  }
}

export function projectJournalSlots(projectId: string): number[] {
  const prefix = `${scopedStorageKey('dinkster.browserSlot', { projectId, personId: undefined })}.journal.`
  const slots = [0]
  const storage = globalThis.localStorage
  for (let index = 0; storage && index < storage.length; index++) {
    const key = storage.key(index)
    if (!key?.startsWith(prefix)) continue
    const slot = Number(key.slice(prefix.length))
    if (Number.isSafeInteger(slot) && slot > 0) slots.push(slot)
  }
  return slots
}

export function workspaceStorageKey(base: string): string {
  return scopedStorageKey(workspaceId === 'primary' ? base : `dinkster.window.${encodeURIComponent(workspaceId)}.${base}`)
}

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
  slot = browserSlot,
): string {
  const { projectId, personId } = scope
  if (slot && /^dinkster\.(openTabs|workspaceOperation\.|tabView\.|pendingEdits|collabSessions)/.test(baseKey)) {
    baseKey = `dinkster.browser.${slot}.${baseKey.slice('dinkster.'.length)}`
  }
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

/** Connection mutations and execution events still belong to the whole project. */
export function documentAuthorityName(baseName: string): string {
  return scopedSharedName(browserSlot ? `${baseName}--browser-${browserSlot}` : baseName)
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
