/**
 * Single invalidation map from engine and Home events to shared store keys in
 * `@dinkster/ui`'s `page-load.ts` store, isolated per backend origin.
 */
import { classifyLibraryChange, type DinksterConnection } from '@dinkster/client'
import { invalidatePageReads, invalidateStoreKeys, type StoreEntrySnapshot } from '@dinkster/ui'
import { canonicalStatusOrigin, subscribeSupervisorStatus } from './shell-route.js'

export type StoreDomain =
  | 'nodes'
  | 'provisional-nodes'
  | 'projects'
  | 'project'
  | 'mounts'
  | 'mount-locations'
  | 'model-settings'
  | 'file-facts'

export type StoreTarget = object & {
  readonly baseUrl?: string | undefined
  readonly usesSharedTransport?: boolean | undefined
}

interface OriginScope {
  readonly owners: Map<string, object>
  readonly homeIds: Map<string, string>
  readonly engineStates: Map<string, string>
  readonly connectionCounts: Map<string, number>
}

const defaultScope: OriginScope = {
  owners: new Map(),
  homeIds: new Map(),
  engineStates: new Map(),
  connectionCounts: new Map(),
}
const scopesByFetch = new WeakMap<Function, OriginScope>()

function currentScope(): OriginScope {
  const fn = typeof globalThis.fetch === 'function' ? globalThis.fetch : undefined
  if (fn === undefined) return defaultScope
  let scope = scopesByFetch.get(fn)
  if (scope === undefined) {
    scope = {
      owners: new Map(),
      homeIds: new Map(),
      engineStates: new Map(),
      connectionCounts: new Map(),
    }
    scopesByFetch.set(fn, scope)
  }
  return scope
}

export function dataStoreOwner(target: StoreTarget | string = ''): object {
  if (typeof target !== 'string' && target.usesSharedTransport !== true) {
    return target
  }
  const baseUrl = typeof target === 'string' ? target : (target.baseUrl ?? '')
  const origin = canonicalStatusOrigin(baseUrl)
  const scope = currentScope()
  let owner = scope.owners.get(origin)
  if (owner === undefined) {
    owner = Object.freeze({ origin })
    scope.owners.set(origin, owner)
  }
  return owner
}

export function storeKey(domain: StoreDomain, ...params: readonly unknown[]): string {
  return JSON.stringify([domain, ...params])
}

export function parseStoreDomain(key: string): StoreDomain | undefined {
  if (!key.startsWith('["')) return undefined
  try {
    const parsed: unknown = JSON.parse(key)
    return Array.isArray(parsed) && typeof parsed[0] === 'string'
      ? (parsed[0] as StoreDomain)
      : undefined
  } catch {
    return undefined
  }
}

const RECONNECT_DOMAINS: ReadonlySet<StoreDomain> = new Set([
  'nodes',
  'provisional-nodes',
  'projects',
  'project',
  'mounts',
  'mount-locations',
  'model-settings',
  'file-facts',
])

const HOME_RESTART_DOMAINS: ReadonlySet<StoreDomain> = new Set([
  'provisional-nodes',
  'projects',
  'project',
  'mounts',
  'mount-locations',
  'model-settings',
  'file-facts',
])

const MOUNT_CHANGE_DOMAINS: ReadonlySet<StoreDomain> = new Set([
  'mounts',
  'mount-locations',
  'model-settings',
  'file-facts',
])

const LIBRARY_AUTHORITY_DOMAINS: ReadonlySet<StoreDomain> = new Set([
  'projects',
  'project',
  'mounts',
  'mount-locations',
  'model-settings',
  'file-facts',
])

function isFileFactMissing(entry: StoreEntrySnapshot): boolean {
  const value = entry.value as { readonly status?: unknown } | undefined
  return value === undefined || value.status !== 'available'
}

export function invalidateStoreDomains(
  target: StoreTarget | string,
  domains: ReadonlySet<StoreDomain> | readonly StoreDomain[],
  options?: { readonly clearVersion?: boolean; readonly notify?: boolean },
): void {
  const domainSet = domains instanceof Set ? domains : new Set(domains)
  invalidateStoreKeys(
    dataStoreOwner(target),
    (key) => {
      const domain = parseStoreDomain(key)
      return domain !== undefined && domainSet.has(domain)
    },
    options,
  )
}

/** `schema_changed`: invalidates node tables older than `epoch`. */
export function invalidateOnSchemaChanged(target: StoreTarget | string, epoch: number): void {
  invalidateStoreKeys(dataStoreOwner(target), (key, entry) => {
    if (parseStoreDomain(key) !== 'nodes') return false
    return typeof entry.version !== 'number' || entry.version < epoch
  })
}

/** `composition_complete`: invalidates node and provisional tables older than `epoch`. */
export function invalidateOnCompositionComplete(target: StoreTarget | string, epoch: number): void {
  invalidateStoreKeys(dataStoreOwner(target), (key, entry) => {
    const domain = parseStoreDomain(key)
    if (domain !== 'nodes' && domain !== 'provisional-nodes') return false
    return typeof entry.version !== 'number' || entry.version < epoch
  })
}

/** `library_changed`: maps library change kinds to project, mount, model-setting, and file-fact keys. */
export function invalidateOnLibraryChanged(
  target: StoreTarget | string,
  kinds: readonly string[] | undefined,
): void {
  const classification = classifyLibraryChange(kinds)
  if (classification === 'authority') {
    invalidateStoreDomains(target, LIBRARY_AUTHORITY_DOMAINS)
    return
  }
  const hasProjects = kinds === undefined || kinds.length === 0 || kinds.includes('project')
  if (hasProjects || classification === 'additions') {
    invalidateStoreKeys(dataStoreOwner(target), (key, entry) => {
      const domain = parseStoreDomain(key)
      if (hasProjects && (domain === 'projects' || domain === 'project')) return true
      if (classification === 'additions' && domain === 'file-facts') return isFileFactMissing(entry)
      return false
    })
  }
}

/** `mounts_changed`: folder scan progress retries missing file facts; mount changes invalidate mount and model stores. */
export function invalidateOnMountsChanged(target: StoreTarget | string, progressOnly = false): void {
  if (progressOnly) {
    invalidateStoreKeys(dataStoreOwner(target), (key, entry) => {
      return parseStoreDomain(key) === 'file-facts' && isFileFactMissing(entry)
    })
    return
  }
  invalidateStoreDomains(target, MOUNT_CHANGE_DOMAINS)
}

/** Connect and reconnect: a new server lifetime clears epoch versions while keeping ETags for conditional 304s. */
export function invalidateOnConnectionLifecycle(
  target: StoreTarget | string,
  event: 'connect' | 'reconnect' | 'disconnect',
): void {
  if (event === 'connect') {
    invalidateStoreDomains(target, ['nodes'], { clearVersion: true, notify: false })
    return
  }
  if (event === 'reconnect') {
    invalidateStoreDomains(target, RECONNECT_DOMAINS, { clearVersion: true })
  }
}

/** Supervisor status observation: invalidates on a new Home `homeId` or an engine reaching `ready`. */
export function invalidateOnHomeStatus(
  baseUrl: string,
  status: { readonly homeId?: string | undefined; readonly state?: string | undefined } | undefined,
): void {
  if (status === undefined) return
  const origin = canonicalStatusOrigin(baseUrl)
  const scope = currentScope()
  if (typeof status.homeId === 'string' && status.homeId !== '') {
    const previousHomeId = scope.homeIds.get(origin)
    scope.homeIds.set(origin, status.homeId)
    if (previousHomeId !== undefined && previousHomeId !== status.homeId) {
      invalidateStoreDomains(origin, HOME_RESTART_DOMAINS, { clearVersion: true })
    }
  }
  if (typeof status.state === 'string') {
    const previousState = scope.engineStates.get(origin)
    scope.engineStates.set(origin, status.state)
    if (status.state === 'ready' && previousState !== undefined && previousState !== 'ready') {
      invalidateStoreDomains(origin, ['nodes', 'provisional-nodes'])
    }
  }
}

export function invalidateProjectsStore(target: StoreTarget | string, projectId?: string): void {
  if (projectId === undefined) {
    invalidateStoreDomains(target, ['projects', 'project'])
    return
  }
  const exactKey = storeKey('project', projectId)
  invalidateStoreKeys(dataStoreOwner(target), (key) => {
    const domain = parseStoreDomain(key)
    return domain === 'projects' || key === exactKey
  })
}

export function invalidateOnUploadPolicyChanged(target: StoreTarget | string): void {
  invalidateStoreDomains(target, ['nodes'])
}

/** Principal change: evicts held answers and ETags so data never crosses principal boundaries. */
export function evictOnPrincipalChanged(connection: DinksterConnection): void {
  invalidateStoreKeys(dataStoreOwner(connection), undefined, { dropValues: true })
  invalidatePageReads(connection, false)
}

const attachedConnections = new WeakMap<
  DinksterConnection,
  { count: number; stop: () => void }
>()

/** Wire one `DinksterConnection`'s events into the shared invalidation map. */
export function attachConnectionInvalidation(connection: DinksterConnection): () => void {
  const existing = attachedConnections.get(connection)
  if (existing !== undefined) {
    existing.count += 1
    let released = false
    return () => {
      if (released) return
      released = true
      existing.count -= 1
      if (existing.count <= 0) {
        attachedConnections.delete(connection)
        existing.stop()
      }
    }
  }

  const stopLibrary = connection.onLibraryChanged((kinds) => {
    invalidateOnLibraryChanged(connection, kinds)
    invalidatePageReads(connection, true)
  })
  const stopMounts = connection.onMountsChanged((progressOnly) => {
    invalidateOnMountsChanged(connection, progressOnly === true)
    if (!progressOnly) invalidatePageReads(connection, true)
  })
  let initialPrincipal = connection.principalGeneration.get()
  const stopPrincipal = connection.principalGeneration.subscribe((generation) => {
    if (generation === initialPrincipal) return
    initialPrincipal = generation
    evictOnPrincipalChanged(connection)
  })
  let initialUploadPolicy = connection.uploadPolicyGeneration.get()
  const stopUploadPolicy = connection.uploadPolicyGeneration.subscribe((generation) => {
    if (generation === initialUploadPolicy) return
    initialUploadPolicy = generation
    invalidateOnUploadPolicyChanged(connection)
  })
  const stopSupervisor = connection.usesSharedTransport
    ? subscribeSupervisorStatus(
        connection.baseUrl,
        (snapshot) => {
          invalidateOnHomeStatus(
            connection.baseUrl,
            snapshot.home ?? (snapshot.probe.kind === 'status' ? snapshot.probe.status : undefined),
          )
        },
        { passive: true },
      )
    : () => {}

  const scope = connection.usesSharedTransport ? currentScope() : undefined
  const origin = connection.usesSharedTransport ? canonicalStatusOrigin(connection.baseUrl) : ''
  if (scope !== undefined) {
    scope.connectionCounts.set(origin, (scope.connectionCounts.get(origin) ?? 0) + 1)
  }

  const record = {
    count: 1,
    stop: () => {
      stopLibrary()
      stopMounts()
      stopPrincipal()
      stopUploadPolicy()
      stopSupervisor()
      if (scope !== undefined) {
        const nextCount = (scope.connectionCounts.get(origin) ?? 1) - 1
        if (nextCount <= 0) {
          scope.connectionCounts.delete(origin)
          const owner = scope.owners.get(origin)
          if (owner !== undefined) {
            invalidateStoreKeys(owner, undefined, { dropValues: true, notify: false })
          }
        } else {
          scope.connectionCounts.set(origin, nextCount)
        }
      }
    },
  }
  attachedConnections.set(connection, record)
  let released = false
  return () => {
    if (released) return
    released = true
    record.count -= 1
    if (record.count <= 0) {
      attachedConnections.delete(connection)
      record.stop()
    }
  }
}
