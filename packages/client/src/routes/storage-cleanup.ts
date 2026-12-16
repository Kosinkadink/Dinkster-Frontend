import {
  libraryStorage,
  record,
  type LibraryStorage,
  type LibraryStorageCleanup,
} from '../dinkster-wire.js'
import {
  callRoute,
  type RouteMethods,
  type RouteTransport,
} from '../http-endpoint.js'

/** Operator-owned temporary storage and collection policy on one engine. */
export class StorageCleanupRoutes implements RouteMethods<'storageCleanup'> {
  constructor(private readonly transport: RouteTransport) {}

  async status(signal?: AbortSignal): Promise<LibraryStorage> {
    const res = await callRoute(this.transport, 'storageCleanup', 'status', {
      cache: 'no-store',
      ...(signal === undefined ? {} : { signal }),
    })
    return libraryStorage(await res.json())
  }

  async policy(limitBytes: number | null): Promise<void> {
    if (
      limitBytes !== null &&
      (!Number.isSafeInteger(limitBytes) || limitBytes <= 0)
    )
      throw new Error('Storage limit must be a positive safe integer or null')
    const res = await callRoute(this.transport, 'storageCleanup', 'policy', {
      body: { limitBytes },
    })
    const value: unknown = await res.json()
    if (
      !record(value) ||
      value['limitBytes'] !== limitBytes ||
      value['collectionEnabled'] !== false
    )
      throw new Error(
        'Storage policy acknowledgment differs from the requested limit',
      )
  }

  async clear(): Promise<LibraryStorageCleanup> {
    const res = await callRoute(this.transport, 'storageCleanup', 'clear', {
      body: {},
      expectedStatuses: [409],
    })
    const value: unknown = await res.json()
    if (
      !record(value) ||
      typeof value['collectionEnabled'] !== 'boolean' ||
      !Array.isArray(value['blocked']) ||
      !value['blocked'].every(
        (reason: unknown) => typeof reason === 'string',
      ) ||
      !['reclaimedBytes', 'reclaimedFiles'].every(
        (key) =>
          typeof value[key] === 'number' &&
          Number.isSafeInteger(value[key]) &&
          value[key] >= 0,
      ) ||
      value['collectionEnabled'] !== (res.status === 200) ||
      value['collectionEnabled'] !== (value['blocked'].length === 0)
    )
      throw new Error('Library cleanup response is malformed')
    return value as unknown as LibraryStorageCleanup
  }
}
