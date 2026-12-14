import type { WorkflowWorkerInput } from './workflow-worker-snapshot.js'
import { WorkflowThreadSender } from './workflow-worker-snapshot.js'
import type { ViewRead } from './workflow-view-worker.js'

export const WORKFLOW_PRIORITY_DISPLAYED_SCENE = 0
export const WORKFLOW_PRIORITY_OTHER_SCENES = 1
export const WORKFLOW_PRIORITY_PROBLEMS = 2
export const WORKFLOW_PRIORITY_COMPILES = 3
export const WORKFLOW_PRIORITY_READERS = 4

export type WorkflowTaskKind =
  | 'scenes'
  | 'problems'
  | 'liveRecipe'
  | 'availabilityStands'
  | 'scopeClosure'
  | 'selectionScopes'
  | 'adjustmentNotice'
  | 'problemFields'
  | 'displayCompanion'
  | 'dependencies'
  | 'replacements'

export interface WorkflowThreadCallbacks<Result> {
  readonly read?: ((query: ViewRead) => unknown) | undefined
  readonly onResult: (id: number, result: Result, dependencies: readonly ViewRead[] | undefined) => void
  readonly onError: (id: number, error: string, canRetry: boolean) => void
  readonly keepAllProvidedSchemas?: boolean
}

interface PendingTask {
  readonly slot: string
  readonly kind: WorkflowTaskKind
  readonly priority: number
  input: WorkflowWorkerInput
  initialAnswers: ReadonlyMap<string, unknown> | undefined
  readonly callbacks: WorkflowThreadCallbacks<unknown>
  sent: boolean
  retried: boolean
}

/** One persistent background worker dedicated to a single open workflow lineage. */
export class WorkflowThread {
  private worker: Worker | undefined
  private workerReady = false
  private sender = new WorkflowThreadSender()
  private nextId = 0
  private nextAsk = 0
  private disposed = false
  private readonly pending = new Map<number, PendingTask>()
  private readonly asks = new Map<number, (answer: unknown) => void>()
  private readonly resetListeners = new Set<() => void>()

  constructor(private readonly spawn: () => Worker) {}

  onReset(listener: () => void): () => void {
    this.resetListeners.add(listener)
    return () => this.resetListeners.delete(listener)
  }

  submit<Input extends WorkflowWorkerInput, Result>(
    slot: string,
    kind: WorkflowTaskKind,
    priority: number,
    input: Input,
    initialAnswers: ReadonlyMap<string, unknown> | undefined,
    callbacks: WorkflowThreadCallbacks<Result>,
  ): number {
    const id = ++this.nextId
    const task: PendingTask = {
      slot,
      kind,
      priority,
      input,
      initialAnswers,
      callbacks: callbacks as WorkflowThreadCallbacks<unknown>,
      sent: false,
      retried: false,
    }
    this.pending.set(id, task)
    this.ensureWorker()
    if (this.workerReady && this.worker !== undefined) {
      this.dispatchTask(id, task)
    }
    return id
  }

  cancel(id: number): void {
    const task = this.pending.get(id)
    if (task === undefined) return
    this.pending.delete(id)
    if (task.sent && this.workerReady && this.worker !== undefined) {
      this.worker.postMessage({ id, cancel: true })
    }
  }

  ask(completedId: number, slot: string, question: unknown): Promise<unknown> {
    if (!this.workerReady || this.worker === undefined) return Promise.resolve(undefined)
    const ask = ++this.nextAsk
    this.worker.postMessage({ id: completedId, slot, ask, question })
    return new Promise((resolve) => {
      this.asks.set(ask, resolve)
    })
  }

  private dispatchTask(id: number, task: PendingTask): void {
    if (this.worker === undefined || !this.workerReady) return
    task.sent = true
    this.sender.send(
      this.worker,
      id,
      task.slot,
      task.kind,
      task.priority,
      task.input,
      task.initialAnswers,
      task.callbacks.keepAllProvidedSchemas === true,
    )
    task.initialAnswers = undefined
  }

  private ensureWorker(): void {
    if (this.worker !== undefined || this.disposed) return
    const worker = this.spawn()
    this.worker = worker
    worker.onmessage = ({ data }: MessageEvent<{
      id: number
      result?: unknown
      error?: string
      reads?: readonly ViewRead[]
      dependencies?: readonly ViewRead[]
      ready?: boolean
      ask?: number
      answer?: unknown
    }>) => {
      if (this.worker !== worker) return
      if (data.ask !== undefined) {
        this.asks.get(data.ask)?.(data.answer)
        this.asks.delete(data.ask)
        return
      }
      if (data.ready) {
        this.workerReady = true
        for (const [id, task] of this.pending) {
          if (!task.sent) this.dispatchTask(id, task)
        }
        return
      }
      const task = this.pending.get(data.id)
      if (task === undefined) return
      if (data.reads !== undefined) {
        const answers = new Map(data.reads.map((query) => [query.key, task.callbacks.read?.(query)]))
        if (this.worker === worker && this.pending.get(data.id) === task) {
          worker.postMessage({ id: data.id, answers })
        }
        return
      }
      this.pending.delete(data.id)
      if (data.error !== undefined && data.result === undefined) {
        task.callbacks.onError(data.id, data.error, false)
      } else {
        task.callbacks.onResult(data.id, data.result, data.dependencies)
      }
    }
    worker.onerror = () => {
      if (this.worker !== worker) return
      worker.onmessage = null
      worker.onerror = null
      worker.terminate()
      this.worker = undefined
      this.workerReady = false
      this.sender = new WorkflowThreadSender()
      this.dropAsks()
      for (const listener of this.resetListeners) listener()
      const interrupted = [...this.pending.entries()]
      this.pending.clear()
      for (const [id, task] of interrupted) {
        if (!task.retried) {
          task.retried = true
          task.sent = false
          this.pending.set(id, task)
        } else {
          task.callbacks.onError(id, 'Workflow worker crashed', false)
        }
      }
      if (this.pending.size > 0) this.ensureWorker()
    }
  }

  private dropAsks(): void {
    for (const resolve of this.asks.values()) resolve(undefined)
    this.asks.clear()
  }

  dispose(): void {
    this.disposed = true
    if (this.worker !== undefined) {
      this.worker.onmessage = null
      this.worker.onerror = null
      this.worker.terminate()
    }
    this.worker = undefined
    this.workerReady = false
    this.sender = new WorkflowThreadSender()
    this.dropAsks()
    this.resetListeners.clear()
    const remaining = [...this.pending.entries()]
    this.pending.clear()
    for (const [id, task] of remaining) {
      task.callbacks.onError(id, 'Workflow closed', false)
    }
  }
}

/** Manages one persistent WorkflowThread per open workflow lineage. */
export class WorkflowThreadPool {
  private readonly threads = new Map<string, WorkflowThread>()
  private readonly pinnedLineages = new Map<string, number>()
  private readonly releaseListeners = new Set<(lineage: string) => void>()

  constructor(
    private readonly spawn: () => Worker = () =>
      new Worker(new URL('./workflow-scenes-thread-worker-entry.ts', import.meta.url), { type: 'module' }),
  ) {}

  threadFor(lineage: string): WorkflowThread {
    let thread = this.threads.get(lineage)
    if (thread === undefined) {
      thread = new WorkflowThread(this.spawn)
      this.threads.set(lineage, thread)
    }
    return thread
  }

  hasThread(lineage: string): boolean {
    return this.threads.has(lineage)
  }

  onReleaseLineage(listener: (lineage: string) => void): () => void {
    this.releaseListeners.add(listener)
    return () => this.releaseListeners.delete(listener)
  }

  pinLineage(lineage: string): void {
    this.pinnedLineages.set(lineage, (this.pinnedLineages.get(lineage) ?? 0) + 1)
  }

  unpinLineage(lineage: string, activeLineages: ReadonlySet<string>): void {
    const count = this.pinnedLineages.get(lineage) ?? 0
    if (count <= 1) this.pinnedLineages.delete(lineage)
    else this.pinnedLineages.set(lineage, count - 1)
    this.retainLineages(activeLineages)
  }

  retainLineages(activeLineages: ReadonlySet<string>): void {
    for (const [lineage, thread] of [...this.threads]) {
      if (activeLineages.has(lineage) || this.pinnedLineages.has(lineage)) continue
      this.threads.delete(lineage)
      thread.dispose()
      for (const listener of this.releaseListeners) listener(lineage)
    }
  }

  dispose(): void {
    this.pinnedLineages.clear()
    const entries = [...this.threads.entries()]
    this.threads.clear()
    for (const [lineage, thread] of entries) {
      thread.dispose()
      for (const listener of this.releaseListeners) listener(lineage)
    }
  }
}
