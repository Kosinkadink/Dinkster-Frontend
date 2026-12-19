import { DEFAULT_PROJECT_ID, workspaceStorageKey } from './projects.js'

/**
 * Approved helper module for browser-persisted UI flags and scoped JSON blobs
 * that live alongside `SettingsRegistry` and `RecoveryStorage`. UI `.tsx`
 * components must call these scoped helpers instead of accessing
 * `localStorage` or `sessionStorage` directly.
 */
export function isPointerTraceEnabled(): boolean {
  try {
    return globalThis.localStorage?.getItem('dinkster.pointerTrace') === '1'
  } catch {
    return false
  }
}

export function readProjectPageFlag(project: string, name: string): boolean {
  const key =
    project === DEFAULT_PROJECT_ID
      ? `dinkster.projectsPage.${name}`
      : `dinkster.p.${project}.projectsPage.${name}`
  try {
    return globalThis.localStorage?.getItem(key) === 'true'
  } catch {
    return false
  }
}

export function writeProjectPageFlag(project: string, name: string, value: boolean): void {
  const key =
    project === DEFAULT_PROJECT_ID
      ? `dinkster.projectsPage.${name}`
      : `dinkster.p.${project}.projectsPage.${name}`
  try {
    if (value) globalThis.localStorage?.setItem(key, 'true')
    else globalThis.localStorage?.removeItem(key)
  } catch {
    // Storage that refuses writes keeps the choice for this page only.
  }
}

export function readScopedJsonArray<T>(
  baseKey: string,
  guard: (entry: unknown) => entry is T,
): T[] {
  try {
    const raw = globalThis.localStorage?.getItem(workspaceStorageKey(baseKey)) ?? '[]'
    const parsed: unknown = JSON.parse(raw)
    return Array.isArray(parsed) ? parsed.filter(guard) : []
  } catch {
    return []
  }
}

/** False when the browser kept nothing; the caller continues for the current session. */
export function writeScopedJsonArray<T>(
  baseKey: string,
  guard: (entry: unknown) => entry is T,
  update: (current: T[]) => T[],
): boolean {
  try {
    const storage = globalThis.localStorage
    if (storage === undefined) return false
    storage.setItem(workspaceStorageKey(baseKey), JSON.stringify(update(readScopedJsonArray(baseKey, guard))))
    return true
  } catch {
    return false
  }
}
