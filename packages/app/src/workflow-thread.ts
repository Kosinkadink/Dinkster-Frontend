import type { ActionViewHost, WorkflowDocument } from '@dinkster/core'
import { scanWorkflowProblems, type WorkflowProblemInput, type WorkflowProblems } from './workflow-problem-scan.js'
import type { ViewRead } from './workflow-view-worker.js'
import { WorkflowThreadSender, type WorkflowWorkerInput } from './workflow-worker-snapshot.js'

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
  | 'queueCompile'
  | 'executionSettings'
  | 'adjustmentNotice'
  | 'problemFields'
  | 'displayCompanion'
  | 'dependencies'
  | 'replacements'

export type WorkflowProblemTaskInput = WorkflowProblemInput & {
  readonly locale: string
}

export interface WorkflowThreadCallbacks<Result> {
  readonly read?: ((query: ViewRead) => unknown) | undefined
  readonly decodeResult?: ((previous: Result | undefined, raw: unknown) => Result) | undefined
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
  cancelled: boolean
  retried: boolean
}

/** One persistent background worker dedicated to a single open workflow lineage. */
export class WorkflowThread {
  private worker: Worker | undefined
  private sender = new WorkflowThreadSender()
  private nextId = 0
  private nextAsk = 0
  private nextProblemSeq = 0
  private problemDependencies: readonly ViewRead[] | undefined
  private readonly displayedFiles = new WeakMap<WorkflowDocument, readonly ViewRead[]>()
  private disposed = false
  private readonly pending = new Map<number, PendingTask>()
  private readonly slotDecoded = new Map<string, unknown>()
  private readonly asks = new Map<number, (answer: unknown) => void>()
  private readonly resetListeners = new Set<() => void>()
  private readonly idleListeners = new Set<() => void>()
  private readonly frames = new Map<number, number>()
  private readonly timers = new Map<number, ReturnType<typeof setTimeout>>()
  private deferredFrame: number | undefined
  private deferredTimer: ReturnType<typeof setTimeout> | undefined
  private editTimer: ReturnType<typeof setTimeout> | undefined
  private editPending = false

  constructor(private readonly spawn: () => Worker) {}

  // Comparisons and offscreen scenes cannot yield once posted. Give the next
  // edit a chance to supersede them without delaying an actual run.
  pausePreviewsForEdit(): void {
    clearTimeout(this.editTimer)
    this.editPending = true
    this.scheduleDeferredFlush()
  }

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
      cancelled: false,
      retried: false,
    }
    this.pending.set(id, task)
    const worker = this.ensureWorker()
    if (worker !== undefined) {
      if (priority <= WORKFLOW_PRIORITY_DISPLAYED_SCENE) {
        this.clearDeferredFlush()
        if (this.editTimer !== undefined) this.pausePreviewsForEdit()
        this.flushDisplayedSlot(slot)
      } else if (kind === 'selectionScopes' && priority === WORKFLOW_PRIORITY_READERS) {
        this.pausePreviewsForEdit()
      } else {
        this.scheduleDeferredFlush()
      }
    }
    return id
  }

  cancel(id: number): void {
    const task = this.pending.get(id)
    if (task === undefined || task.cancelled) return
    if (!task.sent || this.worker === undefined) {
      this.pending.delete(id)
    } else {
      task.cancelled = true
      this.worker.postMessage({ id, cancel: true })
    }
    if (task.priority <= WORKFLOW_PRIORITY_DISPLAYED_SCENE) {
      this.scheduleDeferredFlush()
    }
    this.notifyIdleListeners()
  }

  releaseSlot(slot: string): void {
    for (const [id, task] of this.pending) {
      if (task.slot === slot) this.cancel(id)
    }
    this.sender.releaseSlot(slot)
    if (this.worker !== undefined) {
      // Keep decoding already-posted deltas until the worker acknowledges the release.
      this.worker.postMessage({ id: ++this.nextId, releaseSlot: slot })
    } else {
      this.slotDecoded.delete(slot)
    }
  }

  isSettled(maxPriority = WORKFLOW_PRIORITY_DISPLAYED_SCENE): boolean {
    if (this.disposed) return true
    for (const task of this.pending.values()) {
      if (!task.cancelled && task.priority <= maxPriority) return false
    }
    return true
  }

  whenSettled(maxPriority = WORKFLOW_PRIORITY_DISPLAYED_SCENE): Promise<void> {
    if (this.isSettled(maxPriority)) return Promise.resolve()
    return new Promise((resolve) => {
      const check = (): void => {
        if (!this.isSettled(maxPriority)) return
        this.idleListeners.delete(check)
        resolve()
      }
      this.idleListeners.add(check)
    })
  }

  private notifyIdleListeners(): void {
    if (this.idleListeners.size === 0) return
    for (const listener of [...this.idleListeners]) listener()
  }

  ask(completedId: number, slot: string, question: unknown): Promise<unknown> {
    if (this.worker === undefined) return Promise.resolve(undefined)
    const ask = ++this.nextAsk
    this.worker.postMessage({ id: completedId, slot, ask, question })
    return new Promise((resolve) => {
      this.asks.set(ask, resolve)
    })
  }

  scanProblems(
    input: WorkflowProblemTaskInput,
    reads: Pick<ActionViewHost, 'lookupAnswers' | 'fileFacts'>,
    options?: { readonly signal?: AbortSignal; readonly slot?: string },
  ): Promise<WorkflowProblems> {
    if (options?.signal?.aborted) {
      return Promise.reject(new DOMException('Aborted', 'AbortError'))
    }
    const scheduleKey = ++this.nextProblemSeq
    const slot = options?.slot ?? `problems:req:${scheduleKey}`
    const read = (query: ViewRead): unknown =>
      query.method === 'file'
        ? reads.fileFacts?.(...query.args as Parameters<NonNullable<ActionViewHost['fileFacts']>>)
        : reads.lookupAnswers?.(...query.args as Parameters<NonNullable<ActionViewHost['lookupAnswers']>>)

    return new Promise<WorkflowProblems>((resolve, reject) => {
      let submittedId: number | undefined
      let settled = false
      const cleanupSchedule = (): void => {
        const frame = this.frames.get(scheduleKey)
        if (frame !== undefined) {
          cancelAnimationFrame(frame)
          this.frames.delete(scheduleKey)
        }
        const timer = this.timers.get(scheduleKey)
        if (timer !== undefined) {
          clearTimeout(timer)
          this.timers.delete(scheduleKey)
        }
      }
      const onAbort = (): void => {
        if (settled) return
        settled = true
        cleanupSchedule()
        if (submittedId !== undefined) this.cancel(submittedId)
        reject(new DOMException('Aborted', 'AbortError'))
      }
      options?.signal?.addEventListener('abort', onAbort, { once: true })

      const finish = (fn: () => void): void => {
        if (settled) return
        settled = true
        options?.signal?.removeEventListener('abort', onAbort)
        fn()
      }

      const send = (): void => {
        this.timers.delete(scheduleKey)
        if (settled || this.disposed) {
          finish(() => reject(new Error('Workflow closed')))
          return
        }
        const answers = this.problemDependencies === undefined
          ? undefined
          : new Map(this.problemDependencies.map((query) => [query.key, read(query)]))
        submittedId = this.submit<WorkflowProblemTaskInput, WorkflowProblems>(
          slot,
          'problems',
          WORKFLOW_PRIORITY_PROBLEMS,
          input,
          answers,
          {
            read,
            onResult: (_id, result, dependencies) => {
              if (dependencies !== undefined) this.problemDependencies = dependencies
              finish(() => resolve(result))
            },
            onError: (_id, error) => {
              finish(() => reject(new Error(error)))
            },
          },
        )
      }

      if (typeof requestAnimationFrame === 'undefined') {
        send()
      } else {
        this.frames.set(scheduleKey, requestAnimationFrame(() => {
          this.frames.delete(scheduleKey)
          this.timers.set(scheduleKey, setTimeout(send, 0))
        }))
      }
    })
  }

  // A posted picture runs synchronously before the worker can read its cancel.
  // Keep replacements here, where another edit can still retire them for free.
  private flushDisplayedSlot(slot: string): void {
    for (const [id, task] of this.pending) {
      if (task.slot !== slot || task.priority > WORKFLOW_PRIORITY_DISPLAYED_SCENE) continue
      if (task.sent && task.cancelled) return
      if (!task.sent) this.dispatchTask(id, task)
    }
  }

  private hasDisplayedTaskInFlight(): boolean {
    for (const task of this.pending.values()) {
      if (!task.cancelled && task.priority <= WORKFLOW_PRIORITY_DISPLAYED_SCENE) return true
    }
    return false
  }

  private hasUnsentDeferredTasks(): boolean {
    for (const task of this.pending.values()) {
      if (!task.sent && !task.cancelled && task.priority > WORKFLOW_PRIORITY_DISPLAYED_SCENE) return true
    }
    return false
  }

  private clearDeferredFlush(): void {
    if (this.deferredFrame !== undefined) {
      cancelAnimationFrame(this.deferredFrame)
      this.deferredFrame = undefined
    }
    if (this.deferredTimer !== undefined) {
      clearTimeout(this.deferredTimer)
      this.deferredTimer = undefined
    }
  }

  private scheduleDeferredFlush(): void {
    if (this.disposed || (!this.editPending && !this.hasUnsentDeferredTasks()) || this.hasDisplayedTaskInFlight()) return
    if (this.deferredFrame !== undefined || this.deferredTimer !== undefined) return
    if (typeof requestAnimationFrame === 'undefined') {
      this.deferredTimer = setTimeout(() => {
        this.deferredTimer = undefined
        this.flushDeferredTasks()
      }, 0)
    } else {
      this.deferredFrame = requestAnimationFrame(() => {
        this.deferredFrame = undefined
        this.deferredTimer = setTimeout(() => {
          this.deferredTimer = undefined
          this.flushDeferredTasks()
        }, 0)
      })
    }
  }

  private flushDeferredTasks(): void {
    if (this.disposed || this.worker === undefined || this.hasDisplayedTaskInFlight()) return
    // Start after the frame, so drawing it doesn't consume the input window.
    if (this.editPending) {
      this.editPending = false
      this.editTimer = setTimeout(() => {
        this.editTimer = undefined
        this.scheduleDeferredFlush()
      }, 150)
    }
    const unsent = [...this.pending.entries()]
      .filter(([, task]) => !task.sent && !task.cancelled)
      .sort(([idA, a], [idB, b]) => (a.priority - b.priority) || (idA - idB))
    for (const [id, task] of unsent) {
      if (this.hasDisplayedTaskInFlight()) return
      if (this.editTimer !== undefined && ((task.kind === 'selectionScopes' && task.priority === WORKFLOW_PRIORITY_READERS) ||
        task.kind === 'scenes' || task.kind === 'scopeClosure' || task.kind === 'liveRecipe' ||
        task.kind === 'availabilityStands' || task.kind === 'displayCompanion')) continue
      this.dispatchTask(id, task)
    }
  }

  private dispatchTask(id: number, task: PendingTask): void {
    if (this.worker === undefined) return
    // Share only the questions from this revision. A display read may still see
    // metadata that the compile or problem scan is no longer allowed to use.
    const files = task.input.document && this.displayedFiles.get(task.input.document)
    if (task.kind !== 'scenes' && task.callbacks.read && files?.length) {
      const answers = new Map(task.initialAnswers)
      for (const query of files) {
        const answer = task.callbacks.read(query)
        if (answer === undefined) answers.delete(query.key)
        else answers.set(query.key, answer)
      }
      task.initialAnswers = answers
    }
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

  private ensureWorker(): Worker | undefined {
    if (this.disposed) return undefined
    if (this.worker !== undefined) return this.worker
    const worker = this.spawn()
    this.worker = worker
    worker.onmessage = ({ data }: MessageEvent<{
      id: number
      result?: unknown
      error?: string
      cancelled?: boolean
      reads?: readonly ViewRead[]
      dependencies?: readonly ViewRead[]
      ready?: boolean
      releasedSlot?: string
      ask?: number
      answer?: unknown
    }>) => {
      if (this.worker !== worker) return
      if (data.ask !== undefined) {
        this.asks.get(data.ask)?.(data.answer)
        this.asks.delete(data.ask)
        return
      }
      if (data.ready) return
      if (data.releasedSlot !== undefined) {
        this.slotDecoded.delete(data.releasedSlot)
        return
      }
      const task = this.pending.get(data.id)
      if (task === undefined) return
      if (data.cancelled) {
        this.pending.delete(data.id)
        if (task.priority <= WORKFLOW_PRIORITY_DISPLAYED_SCENE) this.flushDisplayedSlot(task.slot)
        this.scheduleDeferredFlush()
        this.notifyIdleListeners()
        return
      }
      if (data.reads !== undefined) {
        if (task.cancelled) return
        const answers = new Map(data.reads.map((query) => [query.key, task.callbacks.read?.(query)]))
        if (this.worker === worker && this.pending.get(data.id) === task && !task.cancelled) {
          worker.postMessage({ id: data.id, answers })
        }
        return
      }
      this.pending.delete(data.id)
      if (data.error !== undefined && data.result === undefined) {
        if (task.kind === 'scenes') this.slotDecoded.delete(task.slot)
        if (!task.cancelled) task.callbacks.onError(data.id, data.error, false)
      } else {
        let decoded = data.result
        if (decoded !== undefined && task.callbacks.decodeResult !== undefined) {
          decoded = task.callbacks.decodeResult(this.slotDecoded.get(task.slot), decoded)
          this.slotDecoded.set(task.slot, decoded)
        }
        if (!task.cancelled) {
          if (task.kind === 'scenes' && task.priority === WORKFLOW_PRIORITY_DISPLAYED_SCENE && task.input.document) {
            this.displayedFiles.set(task.input.document, data.dependencies?.filter((query) => query.method === 'file') ?? [])
          }
          task.callbacks.onResult(data.id, decoded, data.dependencies)
        }
      }
      if (task.cancelled && task.priority <= WORKFLOW_PRIORITY_DISPLAYED_SCENE) this.flushDisplayedSlot(task.slot)
      this.scheduleDeferredFlush()
      this.notifyIdleListeners()
    }
    worker.onerror = () => {
      if (this.worker !== worker) return
      worker.onmessage = null
      worker.onerror = null
      worker.terminate()
      this.worker = undefined
      this.sender = new WorkflowThreadSender()
      this.slotDecoded.clear()
      this.dropAsks()
      for (const listener of this.resetListeners) listener()
      const interrupted = [...this.pending.entries()].filter(([, task]) => !task.cancelled)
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
      if (this.pending.size > 0) {
        const nextWorker = this.ensureWorker()
        if (nextWorker !== undefined) {
          for (const [id, task] of this.pending) {
            if (!task.sent && task.priority <= WORKFLOW_PRIORITY_DISPLAYED_SCENE) {
              this.dispatchTask(id, task)
            }
          }
          this.scheduleDeferredFlush()
        }
      }
      this.notifyIdleListeners()
    }
    return worker
  }

  private dropAsks(): void {
    for (const resolve of this.asks.values()) resolve(undefined)
    this.asks.clear()
  }

  dispose(): void {
    this.disposed = true
    this.clearDeferredFlush()
    clearTimeout(this.editTimer)
    for (const frame of this.frames.values()) cancelAnimationFrame(frame)
    for (const timer of this.timers.values()) clearTimeout(timer)
    this.frames.clear()
    this.timers.clear()
    if (this.worker !== undefined) {
      this.worker.onmessage = null
      this.worker.onerror = null
      this.worker.terminate()
    }
    this.worker = undefined
    this.sender = new WorkflowThreadSender()
    this.slotDecoded.clear()
    this.dropAsks()
    this.resetListeners.clear()
    const remaining = [...this.pending.entries()]
    this.pending.clear()
    for (const [id, task] of remaining) {
      if (!task.cancelled) task.callbacks.onError(id, 'Workflow closed', false)
    }
    this.notifyIdleListeners()
    this.idleListeners.clear()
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

  isSettled(lineage: string, maxPriority = WORKFLOW_PRIORITY_DISPLAYED_SCENE): boolean {
    return this.threads.get(lineage)?.isSettled(maxPriority) ?? true
  }

  whenSettled(lineage: string, maxPriority = WORKFLOW_PRIORITY_DISPLAYED_SCENE): Promise<void> {
    return this.threads.get(lineage)?.whenSettled(maxPriority) ?? Promise.resolve()
  }

  scanProblems(
    input: WorkflowProblemTaskInput,
    reads: Pick<ActionViewHost, 'lookupAnswers' | 'fileFacts'>,
    options?: { readonly signal?: AbortSignal; readonly slot?: string },
  ): Promise<WorkflowProblems> {
    if (typeof Worker === 'undefined') {
      return Promise.resolve().then(() => scanWorkflowProblems(input, reads))
    }
    return this.threadFor(input.document.lineage).scanProblems(input, reads, options)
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
