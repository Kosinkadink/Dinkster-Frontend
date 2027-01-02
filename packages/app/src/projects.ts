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

import { uuidv4 } from '@dinkster/core'
import { clearRecoveryStorage } from './workflow-recovery-storage.js'

export const DEFAULT_PROJECT_ID = 'default'
export const PROJECT_URL_PARAM = 'dinksterProject'
export const RECOVERY_SLOT_PARAM = 'dinksterRecoverySlot'
export const RECOVERY_SOURCE_PARAM = 'dinksterRecoverySource'

// Only Home's own loopback listener accepts private journals. Remote browsers
// and Vite's separate proxy port use the browser journal for both count and restore.
export function canUseHomeRecovery(): boolean {
  const host = globalThis.location?.hostname
  return !import.meta.env.DINKSTER_HOME_PROXY &&
    (host === 'localhost' || host === '[::1]' || /^127(?:\.\d{1,3}){3}$/.test(host ?? ''))
}

/** Created ids are `p-<random>`; 'default' is reserved for the synthesized default. */
export function validProjectId(value: unknown): value is string {
  return typeof value === 'string' && /^[a-z0-9][a-z0-9-]{0,63}$/.test(value)
}

// ---------------------------------------------------------------------------
// Active-project scope for this window.
// ---------------------------------------------------------------------------

let activeProject = DEFAULT_PROJECT_ID
let activePerson: string | undefined
let activeBinding: string | undefined
let browserSlot = 0
let recoverySlot = 'primary'
let browserJournalKey: string | undefined
let workspaceId = 'primary'
let releaseSlot: (() => void) | undefined
let releaseJournal: (() => void) | undefined
let leasedProject: string | undefined

async function claimBrowserSlot(key: string, slot: number): Promise<(() => void) | undefined> {
  const name = `${key}.${slot}`
  if (navigator.locks) {
    return new Promise<(() => void) | undefined>((resolve, reject) => {
      void navigator.locks.request(name, { ifAvailable: true }, lock => {
        if (lock) return new Promise<void>(release => { resolve(release) })
        resolve(undefined)
        return undefined
      }).catch(reject)
    })
  }
  // On HTTP, hold a connection to an empty database separate from the journal.
  // Only an exclusive version upgrade grants ownership. A crash closes the
  // connection automatically, without relying on pagehide or a heartbeat.
  return new Promise<(() => void) | undefined>((resolve, reject) => {
    let skipped = false
    const skip = () => { skipped = true; resolve(undefined) }
    // A third opener can queue behind an already blocked upgrade without
    // receiving its own blocked event. A timeout can only refuse a slot.
    const timer = setTimeout(skip, 500)
    const claim = (version?: number) => {
      const request = indexedDB.open(name, version)
      let upgraded = false
      request.onblocked = skip
      request.onupgradeneeded = () => {
        if (skipped) request.transaction!.abort()
        else upgraded = true
      }
      request.onerror = () => {
        clearTimeout(timer)
        if (request.error?.name === 'VersionError') skip()
        else reject(request.error)
      }
      request.onsuccess = () => {
        const db = request.result
        if (skipped || !upgraded) {
          db.close()
          if (!skipped && version === undefined) claim(db.version + 1)
          else skip()
          return
        }
        clearTimeout(timer)
        resolve(() => db.close())
      }
    }
    claim()
  })
}

/** A duplicate tab can inherit sessionStorage. Lease the slot before using its journal. */
export async function initializeWorkspace(projectId: string, id?: string): Promise<void> {
  if (id) {
    releaseSlot?.()
    releaseJournal?.()
    releaseSlot = undefined
    releaseJournal = undefined
    leasedProject = undefined
    browserSlot = 0
    recoverySlot = 'primary'
    browserJournalKey = undefined
    workspaceId = id
    return
  }
  if (releaseSlot && leasedProject === projectId) return
  releaseSlot?.()
  releaseJournal?.()
  releaseSlot = undefined
  releaseJournal = undefined
  const key = scopedStorageKey('dinkster.browserSlot', { projectId, personId: undefined })
  let preferred = 0
  try { preferred = Number(sessionStorage.getItem(key)) } catch { /* storage disabled */ }
  const params = new URLSearchParams(globalThis.location?.search)
  const carried = params.get(RECOVERY_SLOT_PARAM)
  let carriedProject = projectIdFromSearch(globalThis.location?.search ?? '')
  try { carriedProject = JSON.parse(params.get(RECOVERY_SOURCE_PARAM) ?? 'null')?.projectId ?? carriedProject } catch { /* invalid hint */ }
  // A departing project's numeric lease cannot select another project's journal.
  if (carriedProject === projectId && carried !== null && /^(0|[1-9][0-9]{0,9})$/.test(carried)) preferred = Number(carried)
  for (let index = -1; ; index++) {
    let slot = index === -1 ? preferred : index
    if (!Number.isSafeInteger(slot) || slot < 0 || (index >= 0 && index === preferred)) continue
    try {
      releaseSlot = await claimBrowserSlot(key, slot)
      if (!releaseSlot) continue
    } catch {
      // With no usable lease store, never write another editor's recovery data.
      slot = crypto.getRandomValues(new Uint32Array(1))[0]! + 1
    }
    browserSlot = slot
    leasedProject = projectId
    workspaceId = slot ? `browser-${slot}` : 'primary'
    browserJournalKey = `${key}.recovery.${slot}`
    // Numeric leases belong to this origin. Independent origins must not write
    // the same Home journal merely because both leased numeric slot zero.
    const url = globalThis.location?.href ? new URL(location.href) : undefined
    let source = url?.searchParams.get(RECOVERY_SOURCE_PARAM) ?? null
    let identity: { projectId?: unknown; slot?: unknown } | null = null
    try {
      if (source !== null) identity = JSON.parse(source)
      if (identity?.projectId !== projectId) {
        // A duplicated tab can inherit a numeric lease but not its ownership.
        source = localStorage.getItem(`${key}.recovery.${preferred}`)
        identity = JSON.parse(source ?? 'null')
      }
      if (!identity?.slot) identity = JSON.parse(localStorage.getItem(browserJournalKey) ?? 'null')
    } catch { /* storage disabled */ }
    recoverySlot = typeof identity?.slot === 'string' && /^browser-[a-f0-9-]{36}$/.test(identity.slot)
      ? identity.slot : `browser-${uuidv4()}`
    try {
      releaseJournal = await claimBrowserSlot(`${key}.home.${recoverySlot}`, 0)
      if (!releaseJournal) {
        recoverySlot = `browser-${uuidv4()}`
        releaseJournal = await claimBrowserSlot(`${key}.home.${recoverySlot}`, 0)
        if (!releaseJournal) throw new Error('Workflow recovery journal is already open')
        if (source !== null) url?.searchParams.set(RECOVERY_SOURCE_PARAM,
          JSON.stringify({ ...JSON.parse(source), transfer: uuidv4() }))
      }
    } catch {
      // Refusing a known journal is safe even when all lease stores fail.
      recoverySlot = `browser-${uuidv4()}`
    }
    try { localStorage.setItem(browserJournalKey, JSON.stringify({ slot: recoverySlot })) } catch { /* storage disabled */ }
    if (slot) {
      // The project deletion warning must include drafts from closed editors too.
      try { localStorage.setItem(`${key}.journal.${slot}`, '1') } catch { /* storage disabled */ }
    }
    try { sessionStorage.setItem(key, String(slot)) } catch { /* storage disabled */ }
    if (url && globalThis.history) {
      url.searchParams.set(RECOVERY_SLOT_PARAM, String(slot))
      history.replaceState(history.state, '', url)
    }
    return
  }
}

export function workflowRecoverySlot(): string {
  return recoverySlot
}

/** A hint to read through the destination Home, never an authority or draft payload. */
export function workflowRecoverySource(): string | undefined {
  if (!activeBinding) return undefined
  return JSON.stringify({ projectId: activeProject, personId: activePerson ?? 'local',
    slot: workflowRecoverySlot(), bindingId: activeBinding, transfer: uuidv4() })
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
export function initializeProjectScope(projectId: string | null | undefined, personId?: string, bindingId?: string): string {
  activeProject = validProjectId(projectId) ? projectId : DEFAULT_PROJECT_ID
  activePerson = personId === 'local' ? undefined : personId
  activeBinding = bindingId
  if (bindingId && browserJournalKey && leasedProject === activeProject) {
    try { localStorage.setItem(browserJournalKey, workflowRecoverySource()!) } catch { /* storage disabled */ }
  }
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
  scope: { projectId: string; personId: string | undefined; bindingId?: string } = {
    projectId: activeProject, personId: activePerson, ...(activeBinding ? { bindingId: activeBinding } : {}),
  },
  slot = browserSlot,
): string {
  const { projectId, personId } = scope
  if (scope.bindingId && /^dinkster\.(openTabs|workspaceOperation\.|tabView\.|pendingEdits|collabSessions)/.test(baseKey)) {
    baseKey = `dinkster.home.${encodeURIComponent(scope.bindingId)}.${baseKey.slice('dinkster.'.length)}`
  }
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
  if (activeBinding) baseName = `${baseName}--home-${encodeURIComponent(activeBinding)}`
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
