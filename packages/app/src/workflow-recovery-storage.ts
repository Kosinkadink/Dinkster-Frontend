/** Full recovery records belong in IndexedDB, not the small settings quota. */
const DATABASE = 'dinkster-workflow-recovery'
const RECORDS = 'records'

export type RecoveryStorage = Pick<Storage, 'length' | 'key' | 'getItem' | 'removeItem'>

const stores = new WeakMap<Storage, Map<string, BrowserRecoveryStorage>>()

function openDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DATABASE, 1)
    request.onupgradeneeded = () => request.result.createObjectStore(RECORDS)
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  })
}

async function transaction<T>(mode: IDBTransactionMode, action: (store: IDBObjectStore) => () => T): Promise<T> {
  const database = await openDatabase()
  try {
    return await new Promise<T>((resolve, reject) => {
      const tx = database.transaction(RECORDS, mode)
      const result = action(tx.objectStore(RECORDS))
      tx.oncomplete = () => resolve(result())
      tx.onabort = () => reject(tx.error ?? new Error('Workflow recovery transaction aborted'))
      tx.onerror = () => reject(tx.error)
    })
  } finally { database.close() }
}

function recoveryKey(scope: string, key: string): boolean {
  const prefix = scope.slice(0, -'openTabs'.length)
  return key === scope || key.startsWith(`${prefix}openTabsCandidate.`) ||
    key.startsWith(`${prefix}openTabsDocumentCandidate.`) || key.startsWith(`${prefix}workspaceOperation.`)
}

class BrowserRecoveryStorage implements RecoveryStorage {
  private records = new Map<string, string>()
  private writes: Promise<unknown> = Promise.resolve()
  private notification = 0

  constructor(readonly local: Storage, readonly scope: string) {}

  get length(): number { return this.records.size }
  key(index: number): string | null { return [...this.records.keys()][index] ?? null }
  getItem(key: string): string | null { return this.records.get(key) ?? null }

  refresh(): Promise<void> {
    const refresh = this.writes.catch(() => undefined).then(async () => {
      this.records = await transaction('readonly', store => {
        const records = new Map<string, string>()
        const cursor = store.openCursor(IDBKeyRange.bound([this.scope, ''], [this.scope, '\uffff']))
        cursor.onsuccess = () => {
          const entry = cursor.result
          if (entry === null) return
          records.set((entry.key as string[])[1]!, entry.value as string)
          entry.continue()
        }
        return () => records
      })
    })
    this.writes = refresh
    return refresh
  }

  private changed(key: string): void {
    if (!key.includes('TabsCandidate.') && !key.includes('TabsDocumentCandidate.')) return
    // This is a cross-window notification only, never a recovery payload.
    try { this.local.setItem(`${this.scope}.changed`, `${Date.now()}:${++this.notification}:${key}`) } catch { /* IndexedDB still protects recovery. */ }
  }

  write(key: string, value: string): Promise<string> {
    const write = this.writes.catch(() => undefined).then(async () => {
      await transaction('readwrite', store => {
        store.put(value, [this.scope, key])
        return () => undefined
      })
      this.records.set(key, value)
      const session = globalThis.sessionStorage
      if (session?.getItem(`${this.scope}.refreshKey`) === key && session.getItem(`${this.scope}.refresh`) === value) {
        session.removeItem(`${this.scope}.refresh`)
        session.removeItem(`${this.scope}.refreshKey`)
      }
      this.changed(key)
      return value
    })
    this.writes = write
    return write
  }

  removeItem(key: string): void {
    const value = this.records.get(key)
    this.records.delete(key)
    this.writes = this.writes.catch(() => undefined).then(async () => {
      await transaction('readwrite', store => {
        const read = store.get([this.scope, key])
        read.onsuccess = () => { if (read.result === value) store.delete([this.scope, key]) }
        return () => undefined
      })
    })
    // Cleanup is best effort; a failed deletion leaves a replayable source.
    void this.writes.catch(() => undefined)
  }

  async discard(): Promise<void> {
    await this.writes.catch(() => undefined)
    this.records.clear()
  }
}

/** Called only after the project's live editor has been disposed. */
export async function clearRecoveryStorage(matches: (key: string) => boolean, local: Storage): Promise<void> {
  const byScope = stores.get(local)
  if (byScope) for (const [scope, storage] of byScope) {
    if (!matches(scope)) continue
    await storage.discard()
    byScope.delete(scope)
  }
  const session = globalThis.sessionStorage
  if (session) for (const key of Array.from({ length: session.length }, (_, index) => session.key(index))) {
    if (key !== null && matches(key)) session.removeItem(key)
  }
  if (typeof indexedDB === 'undefined') return
  await transaction('readwrite', store => {
    const cursor = store.openCursor()
    cursor.onsuccess = () => {
      const entry = cursor.result
      if (entry === null) return
      if (matches((entry.key as string[])[0]!)) entry.delete()
      entry.continue()
    }
    return () => undefined
  })
}

/** Called before constructing a project's AppState, after its person is known. */
export async function prepareRecoveryStorage(scope: string): Promise<void> {
  const local = globalThis.localStorage
  if (local === undefined || typeof indexedDB === 'undefined') return
  const byScope = stores.get(local) ?? new Map<string, BrowserRecoveryStorage>()
  stores.set(local, byScope)
  const storage = byScope.get(scope) ?? new BrowserRecoveryStorage(local, scope)
  await storage.refresh()
  // Preserve legacy sources until their IndexedDB transactions have committed.
  const legacy = Array.from({ length: local.length }, (_, index) => local.key(index))
    .filter((key): key is string => key !== null && recoveryKey(scope, key))
  for (const key of legacy) {
    const raw = local.getItem(key)
    if (raw === null) continue
    if (storage.getItem(key) === null) await storage.write(key, raw)
    if (local.getItem(key) === raw) local.removeItem(key)
  }
  const session = globalThis.sessionStorage
  const raw = session?.getItem(`${scope}.refresh`)
  const key = session?.getItem(`${scope}.refreshKey`)
  if (raw != null && key != null && recoveryKey(scope, key)) {
    await storage.write(key, raw)
    if (session?.getItem(`${scope}.refresh`) === raw) {
      session.removeItem(`${scope}.refresh`)
      session.removeItem(`${scope}.refreshKey`)
    }
  }
  byScope.set(scope, storage)
}

export function recoveryStorage(scope: string): RecoveryStorage | undefined {
  const local = globalThis.localStorage
  return local === undefined ? undefined : stores.get(local)?.get(scope) ?? local
}

export function refreshRecoveryStorage(storage: RecoveryStorage): Promise<void> | undefined {
  if (storage instanceof BrowserRecoveryStorage) return storage.refresh()
}

export function writeRecoveryStorage(storage: RecoveryStorage, key: string, value: string): Promise<string> {
  if (storage instanceof BrowserRecoveryStorage) return storage.write(key, value)
  ;(storage as Storage).setItem(key, value)
  return Promise.resolve(storage.getItem(key) ?? '')
}

/** pagehide cannot await IndexedDB; one window-local snapshot bridges that boundary. */
export function stageRefreshRecovery(scope: string, key: string, value: string): void {
  if (!(recoveryStorage(scope) instanceof BrowserRecoveryStorage)) return
  const session = globalThis.sessionStorage
  if (session === undefined) throw new Error('Workflow refresh storage is unavailable')
  session.setItem(`${scope}.refreshKey`, key)
  session.setItem(`${scope}.refresh`, value)
}
