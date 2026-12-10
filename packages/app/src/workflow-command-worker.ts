import type { ActionViewHost } from '@dinkster/core'
import { workflowCommand, type WorkflowCommandInput, type WorkflowCommandResult } from './workflow-command.js'
import { scanWorkflowProblems, type WorkflowProblemInput, type WorkflowProblems } from './workflow-problem-scan.js'
import type { ViewRead } from './workflow-view-worker.js'
import { WorkflowWorkerSender } from './workflow-worker-snapshot.js'

type ProblemInput = WorkflowProblemInput & { readonly locale: string }
export type WorkflowEvaluationInput = WorkflowCommandInput | ProblemInput
type WorkflowEvaluationResult = WorkflowCommandResult | WorkflowProblems

/** Problems and edits share evaluated interfaces; only the session accepts an edit. */
export class WorkflowCommandWorker {
  private worker: Worker | undefined
  private sender = new WorkflowWorkerSender()
  private nextId = 0
  private readonly frames = new Map<number, number>()
  private readonly timers = new Map<number, ReturnType<typeof setTimeout>>()
  private readonly dependencies = new Map<string, Map<string, readonly ViewRead[]>>()
  private readonly pending = new Map<number, {
    readonly read: (query: ViewRead) => unknown
    readonly resolve: (result: WorkflowEvaluationResult) => void
    readonly reject: (error: Error) => void
    readonly retry: () => void
    lineage?: string
    kind?: string
    retried: boolean
  }>()

  evaluate(input: () => WorkflowCommandInput, read: (query: ViewRead) => unknown): Promise<WorkflowCommandResult> {
    if (typeof Worker === 'undefined') return Promise.resolve().then(() => workflowCommand(input(), read))
    return this.request(input, read, false) as Promise<WorkflowCommandResult>
  }

  scan(input: ProblemInput, reads: Pick<ActionViewHost, 'lookupAnswers' | 'fileFacts'>): Promise<WorkflowProblems> {
    if (typeof Worker === 'undefined') return Promise.resolve().then(() => scanWorkflowProblems(input, reads))
    return this.request(() => input, (query) => query.method === 'file'
      ? reads.fileFacts?.(...query.args as Parameters<NonNullable<ActionViewHost['fileFacts']>>)
      : reads.lookupAnswers?.(...query.args as Parameters<NonNullable<ActionViewHost['lookupAnswers']>>)) as Promise<WorkflowProblems>
  }

  private request(input: () => WorkflowEvaluationInput, read: (query: ViewRead) => unknown, afterPaint = true): Promise<WorkflowEvaluationResult> {
    const id = ++this.nextId
    return new Promise((resolve, reject) => {
      const send = (): void => {
        this.timers.delete(id)
        if (!this.pending.has(id)) return
        let captured: WorkflowEvaluationInput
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
            worker.onmessage = ({ data }: MessageEvent<{ id: number; reads?: readonly ViewRead[]; dependencies?: readonly ViewRead[];
              result?: WorkflowEvaluationResult; error?: string }>) => {
              if (this.worker !== worker) return
              const pending = this.pending.get(data.id)
              if (pending === undefined) return
              try {
                if (data.reads !== undefined) {
                  const answers = new Map(data.reads.map((query) => [query.key, pending.read(query)]))
                  if (this.worker === worker && this.pending.get(data.id) === pending) worker.postMessage({ id: data.id, answers })
                } else {
                  this.pending.delete(data.id)
                  if (data.result !== undefined) {
                    if (pending.lineage !== undefined && pending.kind !== undefined && data.dependencies !== undefined)
                      this.dependencies.get(pending.lineage)?.set(pending.kind, data.dependencies)
                    pending.resolve(data.result)
                  }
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
          const lineage = captured.document.lineage
          const kind = 'invocation' in captured ? JSON.stringify([captured.invocation.command, captured.graphId, captured.path]) : 'problems'
          let dependencies = this.dependencies.get(lineage)
          if (dependencies === undefined) this.dependencies.set(lineage, dependencies = new Map())
          const pending = this.pending.get(id)!
          pending.lineage = lineage
          pending.kind = kind
          // Refresh answers from this request's host; only the questions survive an edit.
          const known = dependencies.get(kind) ?? [...new Map([...dependencies.values()].flat()
            .filter((query) => 'invocation' in captured || query.method === 'file' || query.method === 'lookup')
            .map((query) => [query.key, query])).values()]
          const answers = new Map(known.map((query) => [query.key, read(query)]))
          this.sender.send(this.worker, id, captured, answers)
        } catch (error) {
          this.dispose(error instanceof Error ? error : new Error(String(error)))
        }
      }
      this.pending.set(id, { read, resolve, reject, retry: send, retried: false })
      if (typeof requestAnimationFrame === 'undefined') send()
      else if (!afterPaint) this.timers.set(id, setTimeout(send, 0))
      else this.frames.set(id, requestAnimationFrame(() => {
        this.frames.delete(id)
        this.timers.set(id, setTimeout(send, 0))
      }))
    })
  }

  release(lineage: string): void {
    this.dependencies.delete(lineage)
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
    this.dependencies.clear()
    for (const pending of this.pending.values()) pending.reject(error)
    this.pending.clear()
  }
}
