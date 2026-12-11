/** Full recovery records belong in IndexedDB, not the small settings quota. */
const DATABASE = 'dinkster-workflow-recovery'
const RECORDS = 'records'

export type RecoveryStorage = Pick<Storage, 'length' | 'key' | 'getItem' | 'removeItem'>
export interface RecoveryCheckpoint { readonly key: string; readonly token: string }
export interface RecoveryDocument { readonly id: string; readonly title: string; readonly digest: string }

const stores = new WeakMap<Storage, Map<string, BrowserRecoveryStorage>>()
const preparations = new WeakMap<Storage, Map<string, Promise<void>>>()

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
  private readonly retained = new Map<string, string>()
  private writes: Promise<unknown> = Promise.resolve()
  private notification = 0
  private checkpointSequence = 0
  private discarded = false

  constructor(readonly local: Storage, readonly scope: string) {}

  get length(): number { return this.records.size }
  key(index: number): string | null { return [...this.records.keys()][index] ?? null }
  getItem(key: string): string | null { return this.records.get(key) ?? null }

  retain(key: string, value: string): void {
    this.retained.set(key, value)
    this.records.set(key, value)
  }

  refresh(): Promise<void> {
    const refresh = this.writes.catch(() => undefined).then(async () => {
      if (this.discarded) return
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
      for (const [key, value] of this.retained) this.records.set(key, value)
    })
    this.writes = refresh
    return refresh
  }

  private changed(key: string): void {
    if (!key.includes('TabsCandidate.') && !key.includes('TabsDocumentCandidate.')) return
    // This is a cross-window notification only, never a recovery payload.
    try { this.local.setItem(`${this.scope}.changed`, `${Date.now()}:${++this.notification}:${key}`) } catch { /* IndexedDB still protects recovery. */ }
  }

  write(key: string, value: string, legacy = false): Promise<string> {
    const write = this.writes.catch(() => undefined).then(async () => {
      if (this.discarded) throw new Error('Project recovery was discarded')
      const admitted = await transaction('readwrite', store => {
        let admitted = value
        if (legacy) {
          const read = store.get([this.scope, key])
          read.onsuccess = () => {
            if (read.result === undefined) store.put(value, [this.scope, key])
            else admitted = read.result as string
          }
        } else store.put(value, [this.scope, key])
        return () => admitted
      })
      this.records.set(key, admitted)
      this.retained.delete(key)
      // Session cleanup cannot turn an admitted durable write into a failure.
      try {
        const session = globalThis.sessionStorage
        const raw = session?.getItem(`${this.scope}.refresh`)
        const snapshot = raw ? JSON.parse(raw) as { key: string; value: string } : undefined
        if (snapshot?.key === key && snapshot.value === admitted) session?.removeItem(`${this.scope}.refresh`)
      } catch { /* A retained snapshot is safe to replay. */ }
      this.changed(key)
      return admitted
    })
    this.writes = write
    return write
  }

  removeItem(key: string): void {
    const value = this.records.get(key)
    this.records.delete(key)
    this.retained.delete(key)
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
    this.discarded = true
    await this.writes.catch(() => undefined)
    this.records.clear()
    this.retained.clear()
  }

  checkpoint(key: string, tabs: readonly RecoveryDocument[]): RecoveryCheckpoint | undefined {
    if (this.discarded) return undefined
    const checkpoint = { key: `${this.scope}.pending.${encodeURIComponent(key)}`,
      token: JSON.stringify({ id: `${Date.now()}:${++this.checkpointSequence}`, tabs }) }
    try {
      this.local.setItem(checkpoint.key, checkpoint.token)
      // An earlier fallback must not mask this window's newer shared marker.
      try { globalThis.sessionStorage?.removeItem(checkpoint.key) } catch { /* The shared marker is protected. */ }
    } catch {
      // A small window-local marker can survive when neither the settings
      // quota nor the full refresh snapshot has room for the latest document.
      try { globalThis.sessionStorage.setItem(checkpoint.key, checkpoint.token) } catch {
        // A refused marker must not prevent the document's IndexedDB write.
        return undefined
      }
    }
    return checkpoint
  }

  complete(checkpoint: RecoveryCheckpoint): void {
    if (this.local.getItem(checkpoint.key) === checkpoint.token) this.local.removeItem(checkpoint.key)
    const session = globalThis.sessionStorage
    if (session?.getItem(checkpoint.key) === checkpoint.token) session.removeItem(checkpoint.key)
  }

  stageRefresh(key: string, value: string, checkpoint?: RecoveryCheckpoint): void {
    if (this.discarded) return
    const session = globalThis.sessionStorage
    if (session === undefined) throw new Error('Workflow refresh storage is unavailable')
    session.setItem(`${this.scope}.refresh`, JSON.stringify({ key, value, checkpoint }))
    if (checkpoint) this.complete(checkpoint)
  }
}

/** Called only after the project's live editor has been disposed. */
export async function clearRecoveryStorage(matches: (key: string) => boolean, local: Storage): Promise<void> {
  await Promise.all([...(preparations.get(local) ?? [])]
    .filter(([scope]) => matches(scope)).map(([, pending]) => pending.catch(() => undefined)))
  const byScope = stores.get(local)
  if (byScope) for (const [scope, storage] of byScope) {
    if (!matches(scope)) continue
    await storage.discard()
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
  const pending = preparations.get(local) ?? new Map<string, Promise<void>>()
  preparations.set(local, pending)
  const existing = pending.get(scope)
  if (existing) return existing
  const initialization = initializeRecoveryStorage(scope, local)
  pending.set(scope, initialization)
  try { await initialization } finally { pending.delete(scope) }
}

async function initializeRecoveryStorage(scope: string, local: Storage): Promise<void> {
  const byScope = stores.get(local) ?? new Map<string, BrowserRecoveryStorage>()
  stores.set(local, byScope)
  const storage = byScope.get(scope) ?? new BrowserRecoveryStorage(local, scope)
  // A readable session/legacy source remains useful even when IndexedDB refuses admission.
  await storage.refresh().catch(() => undefined)
  // Preserve legacy sources until their IndexedDB transactions have committed.
  const legacy = Array.from({ length: local.length }, (_, index) => local.key(index))
    .filter((key): key is string => key !== null && recoveryKey(scope, key))
  for (const key of legacy) {
    const raw = local.getItem(key)
    if (raw === null) continue
    try {
      if (storage.getItem(key) === null) storage.retain(key, raw)
      await storage.write(key, raw, true)
      if (local.getItem(key) === raw) local.removeItem(key)
    } catch { /* Keep both the readable source and its in-memory recovery copy. */ }
  }
  const session = globalThis.sessionStorage
  const raw = session?.getItem(`${scope}.refresh`)
  if (raw != null) {
    const snapshot = JSON.parse(raw) as { key: string; value: string; checkpoint?: RecoveryCheckpoint }
    if (typeof snapshot.key !== 'string' || typeof snapshot.value !== 'string' || !recoveryKey(scope, snapshot.key)) {
      throw new Error('Workflow refresh snapshot is unreadable')
    }
    storage.retain(snapshot.key, snapshot.value)
    try {
      await storage.write(snapshot.key, snapshot.value)
      if (snapshot.checkpoint?.key.startsWith(`${scope}.pending.`)) storage.complete(snapshot.checkpoint)
      if (session?.getItem(`${scope}.refresh`) === raw) session.removeItem(`${scope}.refresh`)
    } catch { /* Session recovery must open even when its durable copy cannot be written. */ }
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
export function stageRefreshRecovery(scope: string, key: string, value: string, checkpoint?: RecoveryCheckpoint): void {
  const storage = recoveryStorage(scope)
  if (storage instanceof BrowserRecoveryStorage) storage.stageRefresh(key, value, checkpoint)
}

export function beginRecoveryCheckpoint(storage: RecoveryStorage, key: string, tabs: readonly RecoveryDocument[]): RecoveryCheckpoint | undefined {
  return storage instanceof BrowserRecoveryStorage ? storage.checkpoint(key, tabs) : undefined
}

export function completeRecoveryCheckpoint(storage: RecoveryStorage, checkpoint: RecoveryCheckpoint): void {
  if (storage instanceof BrowserRecoveryStorage) storage.complete(checkpoint)
}

export function incompleteRecoveryDocuments(scope: string): readonly RecoveryDocument[] {
  const documents = new Map<string, RecoveryDocument>()
  for (const name of ['localStorage', 'sessionStorage'] as const) {
    try {
      const storage = globalThis[name]
      for (let index = 0; storage && index < storage.length; index += 1) {
        const key = storage.key(index)
        if (!key?.startsWith(`${scope}.pending.`)) continue
        try {
          const value = JSON.parse(storage.getItem(key) ?? '{}') as { tabs?: RecoveryDocument[] }
          if (!Array.isArray(value.tabs)) continue
          for (const tab of value.tabs) if (typeof tab?.id === 'string' && typeof tab.title === 'string' && typeof tab.digest === 'string') {
            documents.set(tab.id, tab)
          }
        } catch { /* An older checkpoint has no document identity. */ }
      }
    } catch { /* One browser store may be inaccessible while the other is readable. */ }
  }
  return [...documents.values()]
}
