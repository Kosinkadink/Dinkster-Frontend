import type { DinksterConnection, MemoryRoutes, MemoryStatus } from '@dinkster/client'

type MemoryConnection = Pick<DinksterConnection, 'status' | 'onMemoryStatus'> & { readonly api: { readonly memory: Pick<MemoryRoutes, 'status'> } } & Partial<Pick<DinksterConnection, 'principalGeneration'>>
type Timer = ReturnType<typeof setInterval>

interface MemoryObserver {
  readonly accept: (status: MemoryStatus, details: boolean, receivedAt: number) => void
  readonly fail: (error: unknown, details: boolean) => void
}

const shared = new WeakMap<MemoryConnection, {
  generation: number
  controller: MemoryStatusController
  observers: Set<MemoryObserver>
  status: { value: MemoryStatus; receivedAt: number } | undefined
  details: { value: MemoryStatus; receivedAt: number } | undefined
}>()
let nextObserver = 0

/** StatusBar and Resources share telemetry, polling and detail demand for one connection. */
export function observeMemoryStatus(connection: MemoryConnection, accept: MemoryObserver['accept'], fail: MemoryObserver['fail']) {
  let entry = shared.get(connection)
  const generation = connection.principalGeneration?.get() ?? 0
  if (entry && entry.generation !== generation) {
    entry.controller.dispose()
    entry = undefined
  }
  if (!entry) {
    const observers = new Set<MemoryObserver>()
    const current = {
      generation,
      observers,
      controller: new MemoryStatusController(connection, (status, details) => {
        if ((connection.principalGeneration?.get() ?? 0) !== generation) return
        const receivedAt = Date.now()
        if (details) current.details = { value: status, receivedAt }
        else current.status = { value: status, receivedAt }
        for (const observer of observers) observer.accept(status, details, receivedAt)
      }, (error, details) => {
        if ((connection.principalGeneration?.get() ?? 0) !== generation) return
        for (const observer of observers) observer.fail(error, details)
      }),
      status: undefined as { value: MemoryStatus; receivedAt: number } | undefined,
      details: undefined as { value: MemoryStatus; receivedAt: number } | undefined,
    }
    shared.set(connection, (entry = current))
  }
  const current = entry
  const observer = { accept, fail }
  const id = ++nextObserver
  const expanded = new Set<string>()
  current.observers.add(observer)
  if (current.status) accept(current.status.value, false, current.status.receivedAt)
  if (current.details) accept(current.details.value, true, current.details.receivedAt)
  return {
    refresh: (details = false) => current.controller.refresh(details),
    refreshDetails: () => current.controller.refreshDetails(),
    setExpanded: (consumer: string, value: boolean) => {
      const key = `${id}:${consumer}`
      if (value) expanded.add(key)
      else expanded.delete(key)
      current.controller.setExpanded(key, value)
    },
    dispose: () => {
      current.observers.delete(observer)
      if (current.observers.size === 0) {
        current.controller.dispose()
        if (shared.get(connection) === current) shared.delete(connection)
      } else for (const key of expanded) current.controller.setExpanded(key, false)
    },
  }
}

/** Owns push/poll selection and detail-fetch lifetime; timers are injectable for unit tests. */
export class MemoryStatusController {
  private pollTimer: Timer | undefined
  private detailTimer: Timer | undefined
  private readonly expanded = new Set<string>()
  private readonly disposers: (() => void)[]
  private lastPushAt = -Infinity
  private pushVersion = 0
  private detailGeneration = 0
  private baseRequestGeneration = 0
  private detailRequestGeneration = 0
  private hasStatus = false
  private disposed = false

  constructor(
    private readonly connection: MemoryConnection,
    private readonly accept: (status: MemoryStatus, details: boolean) => void,
    private readonly fail: (error: unknown, details: boolean) => void,
    private readonly every: (fn: () => void, ms: number) => Timer = (fn, ms) => setInterval(fn, ms),
    private readonly stopTimer: (timer: Timer) => void = (timer) => clearInterval(timer),
    private readonly now: () => number = Date.now,
  ) {
    this.disposers = [
      connection.onMemoryStatus((status) => {
        if (this.disposed) return
        this.lastPushAt = this.now()
        this.pushVersion++
        this.baseRequestGeneration++
        this.detailGeneration++
        this.hasStatus = true
        this.accept(status, false)
      }),
      connection.status.subscribe((state) => { if (state !== 'connected') this.refresh() }),
    ]
    this.refresh()
    this.pollTimer = this.every(() => {
      if (this.connection.status.get() !== 'connected' || this.now() - this.lastPushAt > 6000) this.refresh()
    }, 5000)
  }

  refresh(details = false): void {
    if (this.disposed) return
    const requestGeneration = details ? ++this.detailRequestGeneration : ++this.baseRequestGeneration
    const pushVersion = this.pushVersion
    const detailGeneration = this.detailGeneration
    void this.connection.api.memory.status(details).then((status) => {
      if (this.disposed || requestGeneration !== (details ? this.detailRequestGeneration : this.baseRequestGeneration) ||
        (details ? detailGeneration !== this.detailGeneration : pushVersion !== this.pushVersion)) return
      if (details && !this.hasStatus) this.baseRequestGeneration++
      this.hasStatus = true
      this.accept(status, details)
    }, (error) => {
      if (!this.disposed && requestGeneration === (details ? this.detailRequestGeneration : this.baseRequestGeneration) &&
        (details ? detailGeneration === this.detailGeneration : pushVersion === this.pushVersion)) this.fail(error, details)
    })
  }

  setExpanded(consumer: string, expanded: boolean): void {
    if (this.disposed) return
    this.detailGeneration++
    if (expanded) this.expanded.add(consumer)
    else this.expanded.delete(consumer)
    if (this.expanded.size > 0) {
      this.refresh(true)
      if (this.detailTimer === undefined) this.detailTimer = this.every(() => this.refresh(true), 10000)
    } else if (this.detailTimer !== undefined) {
      this.stopTimer(this.detailTimer)
      this.detailTimer = undefined
    }
  }

  refreshDetails(): void {
    if (this.expanded.size === 0) return
    this.detailGeneration++
    this.refresh(true)
  }

  dispose(): void {
    this.disposed = true
    this.detailGeneration++
    if (this.pollTimer !== undefined) this.stopTimer(this.pollTimer)
    if (this.detailTimer !== undefined) this.stopTimer(this.detailTimer)
    this.disposers.forEach((dispose) => dispose())
  }
}
