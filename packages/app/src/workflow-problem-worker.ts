import type { ActionViewHost, Json } from '@dinkster/core'
import type { WorkflowProblemInput, WorkflowProblems } from './workflow-problem-scan.js'
import { WorkflowWorkerSender, type WorkflowWorkerSnapshot } from './workflow-worker-snapshot.js'

export type ProblemRead = { readonly key: string } & (
  | { readonly kind: 'lookup'; readonly lookup: string; readonly args: readonly Json[] }
  | { readonly kind: 'file'; readonly digest: string }
)
export type ProblemWorkerRequest =
  | ({ readonly id: number } & WorkflowWorkerSnapshot<WorkflowProblemInput>)
  | { readonly id: number; readonly answers: ReadonlyMap<string, unknown> }
  | { readonly id: number; readonly releaseLineage: string }
export type ProblemWorkerReply = { readonly id: number } & (
  | { readonly reads: readonly ProblemRead[] }
  | { readonly result: WorkflowProblems }
  | { readonly error: string }
)

/** Evaluation runs off-thread; only reads of already-held answers return to the UI. */
export class WorkflowProblemWorker {
  private worker: Worker | undefined
  private sender = new WorkflowWorkerSender()
  private nextId = 0
  private readonly frames = new Map<number, number>()
  private readonly timers = new Map<number, ReturnType<typeof setTimeout>>()
  private readonly pending = new Map<number, {
    readonly reads: Pick<ActionViewHost, 'lookupAnswers' | 'fileFacts'>
    readonly resolve: (result: WorkflowProblems) => void
    readonly reject: (error: Error) => void
  }>()

  scan(input: WorkflowProblemInput, reads: Pick<ActionViewHost, 'lookupAnswers' | 'fileFacts'>): Promise<WorkflowProblems> {
    if (typeof Worker === 'undefined') return import('./workflow-problem-scan.js').then(({ scanWorkflowProblems }) => scanWorkflowProblems(input, reads))
    const id = ++this.nextId
    return new Promise((resolve, reject) => {
      this.pending.set(id, { reads, resolve, reject })
      const send = (): void => {
        this.timers.delete(id)
        if (!this.pending.has(id)) return
        if (this.worker === undefined) {
          const worker = new Worker(new URL('./workflow-problem-worker-entry.ts', import.meta.url), { type: 'module' })
          this.worker = worker
          worker.onmessage = ({ data }: MessageEvent<ProblemWorkerReply>) => {
            if (this.worker !== worker) return
            const pending = this.pending.get(data.id)
            if (pending === undefined) return
            if ('reads' in data) {
              const answers = new Map(data.reads.map((read) => [read.key, read.kind === 'file'
                ? pending.reads.fileFacts?.(read.digest) : pending.reads.lookupAnswers?.(read.lookup, read.args)]))
              worker.postMessage({ id: data.id, answers } satisfies ProblemWorkerRequest)
            } else {
              this.pending.delete(data.id)
              if ('error' in data) pending.reject(new Error(data.error))
              else pending.resolve(data.result)
            }
          }
          worker.onerror = () => {
            if (this.worker === worker) this.dispose()
          }
        }
        this.sender.send(this.worker, id, input)
      }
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

  dispose(): void {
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
    for (const pending of this.pending.values()) pending.reject(new Error('Workflow problem worker stopped'))
    this.pending.clear()
  }
}
