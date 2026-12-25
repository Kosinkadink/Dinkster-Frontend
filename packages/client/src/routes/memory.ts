import { decodeMemoryStatus, record, type MemoryStatus } from '../dinkster-wire.js'
import { callRoute, type RouteMethods, type RouteTransport } from '../http-endpoint.js'
import { requestWithDeadline } from '../request-deadline.js'

/** Memory telemetry, peak resets, and unloads on one engine. */
export class MemoryRoutes implements RouteMethods<'memory'> {
  private readonly reads = new Map<
    boolean,
    { principal: AbortSignal; promise: Promise<MemoryStatus> }
  >()

  constructor(
    private readonly transport: RouteTransport,
    private readonly principal: () => AbortSignal,
  ) {}

  /** Read memory telemetry; concurrent reads for one principal share a request. */
  async status(details = false): Promise<MemoryStatus> {
    const principal = this.principal()
    const pending = this.reads.get(details)
    if (pending?.principal === principal) return pending.promise
    const promise = requestWithDeadline(
      async (signal) => {
        const res = await callRoute(this.transport, 'memory', 'status', {
          ...(details ? { query: { details: '1' } } : {}),
          signal,
        })
        const status = decodeMemoryStatus(await res.json())
        if (status === undefined)
          throw new Error('memory status response is malformed')
        return status
      },
      undefined,
      principal,
    )
    this.reads.set(details, { principal, promise })
    try {
      return await promise
    } finally {
      if (this.reads.get(details)?.promise === promise) this.reads.delete(details)
    }
  }

  async resetPeak(device: string): Promise<void> {
    await callRoute(this.transport, 'memory', 'resetPeak', { body: { device } })
  }

  /** Unload a device's sheddable memory, or one consumer's item. */
  async trim(
    device: string,
    consumer?: string,
    item?: string,
  ): Promise<{ readonly requestedBytes: number; readonly freedBytes: number }> {
    const res = await callRoute(this.transport, 'memory', 'trim', {
      body: {
        device,
        ...(consumer === undefined ? {} : { consumers: [consumer] }),
        ...(item === undefined ? {} : { items: [item] }),
      },
    })
    const result: unknown = await res.json()
    if (
      !record(result) ||
      typeof result['requestedBytes'] !== 'number' ||
      typeof result['freedBytes'] !== 'number'
    )
      throw new Error('memory trim response is malformed')
    return {
      requestedBytes: result['requestedBytes'],
      freedBytes: result['freedBytes'],
    }
  }
}
