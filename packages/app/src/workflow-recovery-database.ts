const DATABASE = 'dinkster-workflow-recovery'
const RECORDS = 'records'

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
