import { workflowCommand, type WorkflowCommandInput, type WorkflowCommandResult } from './workflow-command.js'
import type { ViewRead } from './workflow-view-worker.js'
import { WorkflowWorkerSender } from './workflow-worker-snapshot.js'

/** Each edit keeps its own evaluation; only the session may accept its result. */
export class WorkflowCommandWorker {
  private worker: Worker | undefined
  private sender = new WorkflowWorkerSender()
  private nextId = 0
  private readonly frames = new Map<number, number>()
  private readonly timers = new Map<number, ReturnType<typeof setTimeout>>()
  private readonly pending = new Map<number, {
    readonly read: (query: ViewRead) => unknown
    readonly resolve: (result: WorkflowCommandResult) => void
    readonly reject: (error: Error) => void
    readonly retry: () => void
    retried: boolean
  }>()

  evaluate(input: () => WorkflowCommandInput, read: (query: ViewRead) => unknown): Promise<WorkflowCommandResult> {
    if (typeof Worker === 'undefined') return Promise.resolve().then(() => workflowCommand(input(), read))
    const id = ++this.nextId
    return new Promise((resolve, reject) => {
      const send = (): void => {
        this.timers.delete(id)
        if (!this.pending.has(id)) return
        let captured: WorkflowCommandInput
        try {
          captured = input()
        } catch (error) {
          this.pending.delete(id)
          reject(error instanceof Error ? error : new Error(String(error)))
          return
        }
        try {
          if (this.worker === undefined) {
            const worker = new Worker(new URL('./workflow-command-worker-entry.ts', import.meta.url), { type: 'module' })
            this.worker = worker
            worker.onmessage = ({ data }: MessageEvent<{ id: number; reads?: readonly ViewRead[]; result?: WorkflowCommandResult; error?: string }>) => {
              if (this.worker !== worker) return
              const pending = this.pending.get(data.id)
              if (pending === undefined) return
              try {
                if (data.reads !== undefined) {
                  const answers = new Map(data.reads.map((query) => [query.key, pending.read(query)]))
                  if (this.worker === worker && this.pending.get(data.id) === pending) worker.postMessage({ id: data.id, answers })
                } else {
                  this.pending.delete(data.id)
                  if (data.result !== undefined) pending.resolve(data.result)
                  else pending.reject(new Error(data.error ?? 'Command evaluation failed'))
                }
              } catch (error) {
                if (this.worker === worker) this.dispose(error instanceof Error ? error : new Error(String(error)))
              }
            }
            worker.onerror = () => {
              if (this.worker !== worker) return
              worker.onmessage = null
              worker.onerror = null
              worker.terminate()
              this.worker = undefined
              this.sender = new WorkflowWorkerSender()
              for (const frame of this.frames.values()) cancelAnimationFrame(frame)
              for (const timer of this.timers.values()) clearTimeout(timer)
              this.frames.clear()
              this.timers.clear()
              for (const [id, pending] of this.pending) {
                if (pending.retried) {
                  this.pending.delete(id)
                  pending.reject(new Error('This workflow could not be updated. Please try again.'))
                } else {
                  pending.retried = true
                  pending.retry()
                }
              }
            }
          }
          this.sender.send(this.worker, id, captured)
        } catch (error) {
          this.dispose(error instanceof Error ? error : new Error(String(error)))
        }
      }
      this.pending.set(id, { read, resolve, reject, retry: send, retried: false })
      if (typeof requestAnimationFrame === 'undefined') send()
      else this.frames.set(id, requestAnimationFrame(() => {
        this.frames.delete(id)
        this.timers.set(id, setTimeout(send, 0))
      }))
    })
  }

  release(lineage: string): void {
    if (this.worker !== undefined) this.sender.release(this.worker, lineage)
  }

  dispose(error = new Error('Command worker stopped')): void {
    if (this.worker !== undefined) {
      this.worker.onmessage = null
      this.worker.onerror = null
      this.worker.terminate()
    }
    this.worker = undefined
    this.sender = new WorkflowWorkerSender()
    for (const frame of this.frames.values()) cancelAnimationFrame(frame)
    for (const timer of this.timers.values()) clearTimeout(timer)
    this.frames.clear()
    this.timers.clear()
    for (const pending of this.pending.values()) pending.reject(error)
    this.pending.clear()
  }
}
