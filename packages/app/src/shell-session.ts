import { asConnectionId } from '@dinkster/core'
import { DinksterConnection } from '@dinkster/client'
import { registerAppSettings } from './app-settings.js'
import { attachConnectionInvalidation } from './data-invalidation.js'
import { SettingsRegistry } from './settings.js'
import { desktopInstallationUpdates } from './installation-updates.js'

export interface ShellSession {
  readonly connection: DinksterConnection
  readonly settings: SettingsRegistry
  dispose(): void
}

export function createShellSession(options?: {
  readonly connection?: DinksterConnection
  readonly settings?: SettingsRegistry
  readonly storage?: Pick<Storage, 'getItem' | 'setItem'>
}): ShellSession {
  const connection =
    options?.connection ??
    new DinksterConnection({
      id: asConnectionId('shell'),
      baseUrl: '',
      clientId: 'shell',
    })
  const settings =
    options?.settings ?? new SettingsRegistry(options?.storage ?? globalThis.localStorage)
  if (options?.settings === undefined) {
    registerAppSettings(settings)
  }
  const detachInvalidation = attachConnectionInvalidation(connection)
  const stopUpdates = desktopInstallationUpdates()?.retain()
  const onStorage = (event: StorageEvent) => {
    settings.refreshFromStorage(event.key)
  }
  globalThis.addEventListener?.('storage', onStorage)
  return {
    connection,
    settings,
    dispose() {
      detachInvalidation()
      stopUpdates?.()
      globalThis.removeEventListener?.('storage', onStorage)
    },
  }
}

let cachedSession:
  | {
      readonly fetchRef: typeof fetch | undefined
      readonly storageRef: Storage | undefined
      readonly session: ShellSession
    }
  | undefined

/**
 * Process-scoped shell session shared by bootstrap, Shell, ProjectsPage, and
 * project-opening reads. Automatically refreshes if a test harness replaces
 * `globalThis.fetch` or `globalThis.localStorage`.
 */
export function sharedShellSession(): ShellSession {
  const fetchRef = globalThis.fetch
  const storageRef = globalThis.localStorage
  if (
    cachedSession !== undefined &&
    cachedSession.fetchRef === fetchRef &&
    cachedSession.storageRef === storageRef
  ) {
    cachedSession.session.settings.refreshFromStorage(null)
    return cachedSession.session
  }
  cachedSession?.session.dispose()
  const session = createShellSession({ storage: storageRef })
  cachedSession = { fetchRef, storageRef, session }
  return session
}
