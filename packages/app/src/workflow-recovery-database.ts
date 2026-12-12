const DATABASE = 'dinkster-workflow-recovery'
const RECORDS = 'records'

export type RecoveryOperation =
  | { readonly kind: 'read' }
  | { readonly kind: 'write'; readonly key: string; readonly value: string; readonly legacy: boolean }
  | { readonly kind: 'remove'; readonly key: string; readonly expected: string | undefined }
  | { readonly kind: 'clear' }

export type RecoveryResult = Map<string, string> | string | undefined

export function runRecoveryOperation(scope: string, operation: RecoveryOperation): Promise<RecoveryResult> {
  return recoveryTransaction<RecoveryResult>(operation.kind === 'read' ? 'readonly' : 'readwrite', store => {
    if (operation.kind === 'read' || operation.kind === 'clear') {
      const records = new Map<string, string>()
      const cursor = store.openCursor(IDBKeyRange.bound([scope, ''], [scope, '\uffff']))
      cursor.onsuccess = () => {
        const entry = cursor.result
        if (entry === null) return
        if (operation.kind === 'clear') entry.delete()
        else records.set((entry.key as string[])[1]!, entry.value as string)
        entry.continue()
      }
      return () => operation.kind === 'read' ? records : undefined
    }
    if (operation.kind === 'remove') {
      const read = store.get([scope, operation.key])
      read.onsuccess = () => { if (read.result === operation.expected) store.delete([scope, operation.key]) }
      return () => undefined
    }
    let admitted = operation.value
    if (operation.legacy) {
      const read = store.get([scope, operation.key])
      read.onsuccess = () => {
        if (read.result === undefined) store.put(operation.value, [scope, operation.key])
        else admitted = read.result as string
      }
    } else store.put(operation.value, [scope, operation.key])
    return () => admitted
  })
}

function openDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DATABASE, 1)
    request.onupgradeneeded = () => request.result.createObjectStore(RECORDS)
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  })
}

export async function recoveryTransaction<T>(mode: IDBTransactionMode, action: (store: IDBObjectStore) => () => T): Promise<T> {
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
