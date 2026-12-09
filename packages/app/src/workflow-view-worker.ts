import type { NodeSchema, WorkflowDocument } from '@dinkster/core'
import { WorkflowWorkerSender } from './workflow-worker-snapshot.js'

interface ViewInput {
  readonly document: WorkflowDocument | undefined
  readonly schemas: ReadonlyMap<string, NodeSchema>
}
interface Request<Input> {
  readonly input: Input
  readonly signature: string
  readonly read: ((query: ViewRead) => unknown) | undefined
}
export interface ViewRead {
  readonly key: string
  readonly method: string
  readonly args: readonly unknown[]
}
interface Slot<Input, Result> {
  desired: Request<Input>
  running: Request<Input> | undefined
  completed: Request<Input> | undefined
  result: Result | undefined
  completion: Promise<void>
  settle: (() => void) | undefined
}
export function sameExecutionDocument(left: WorkflowDocument, right: WorkflowDocument): boolean {
  return left === right || (Object.keys(left).length === Object.keys(right).length &&
    Object.entries(right).every(([key, value]) => key === 'view' || value === left[key as keyof WorkflowDocument]))
}

const same = <Input extends ViewInput>(a: Request<Input> | undefined, b: Request<Input>, executionOnly: boolean): boolean => a !== undefined &&
  (a.input.document === b.input.document || (executionOnly && a.input.document !== undefined && b.input.document !== undefined &&
    sameExecutionDocument(a.input.document, b.input.document))) &&
  a.input.schemas === b.input.schemas && a.signature === b.signature

/** One running evaluation per view; newer snapshots replace queued work. */
export class WorkflowViewWorker<Input extends ViewInput, Result> {
  private worker: Worker | undefined
  private sender = new WorkflowWorkerSender()
  private nextId = 0
  private readonly slots = new Map<string, Slot<Input, Result>>()
  private readonly pending = new Map<number, Slot<Input, Result>>()
  private readonly frames = new Map<number, number>()
  private readonly timers = new Map<number, ReturnType<typeof setTimeout>>()
  private readonly executionOnly: boolean
  private readonly immediate: boolean
  private received: Result | undefined

  constructor(private readonly spawn: () => Worker, private readonly evaluate: (input: Input, read?: (query: ViewRead) => unknown) => Result,
    private readonly changed: () => void, private readonly options?: { readonly executionOnly?: boolean; readonly immediate?: boolean;
      readonly receiveResult?: (previous: Result | undefined, value: unknown) => Result }) {
    this.executionOnly = options?.executionOnly === true
    this.immediate = options?.immediate === true
  }

  snapshot(key: string, input: Input, signature: string, read?: (query: ViewRead) => unknown): { readonly result: Result | undefined; readonly pending: boolean; readonly completion: Promise<void> } {
    if (typeof Worker === 'undefined') return { result: this.evaluate(input, read), pending: false, completion: Promise.resolve() }
    const desired = { input, signature, read }
    let slot = this.slots.get(key)
    if (slot === undefined) {
      slot = { desired, running: undefined, completed: undefined, result: undefined, completion: Promise.resolve(), settle: undefined }
      this.slots.set(key, slot)
    }
    const previousLineage = slot.desired.input.document?.lineage
    slot.desired = desired
    if (previousLineage !== undefined && previousLineage !== input.document?.lineage) this.releaseUnusedLineage(previousLineage)
    if (!same(slot.completed, desired, this.executionOnly) && slot.settle === undefined) {
      slot.completion = new Promise((resolve) => { slot!.settle = resolve })
    }
    if (!same(slot.completed, desired, this.executionOnly) && slot.running === undefined) this.start(slot)
    return { result: slot.result, pending: !same(slot.completed, desired, this.executionOnly), completion: slot.completion }
  }

  private start(slot: Slot<Input, Result>): void {
    const id = ++this.nextId
    slot.running = slot.desired
    this.pending.set(id, slot)
    const send = (): void => {
      this.timers.delete(id)
      if (!this.pending.has(id)) return
      if (this.worker === undefined) {
        const worker = this.spawn()
        this.worker = worker
        worker.onmessage = ({ data }: MessageEvent<{ id: number; result?: Result; error?: string; reads?: readonly ViewRead[]; reset?: boolean }>) => {
          if (this.worker !== worker) return
          if (data.reset) this.received = undefined
          const result = data.result === undefined ? undefined : this.options?.receiveResult === undefined ? data.result
            : (this.received = this.options.receiveResult(this.received, data.result))
          const slot = this.pending.get(data.id)
          if (slot === undefined) return
          if (data.reads !== undefined) {
            worker.postMessage({ id: data.id, answers: new Map(data.reads.map((query) => [query.key, slot.running!.read?.(query)])) })
            return
          }
          this.pending.delete(data.id)
          const finished = slot.running!
          slot.running = undefined
          if (!same(finished, slot.desired, this.executionOnly)) {
            this.start(slot)
            return
          }
          const settle = slot.settle
          slot.settle = undefined
          if (result !== undefined) {
            slot.result = result
            slot.completed = finished
            this.changed()
          } else console.error('Workflow view evaluation failed', data.error)
          settle?.()
        }
        worker.onerror = () => {
          if (this.worker === worker) this.dispose()
        }
      }
      slot.running = slot.desired
      this.sender.send(this.worker!, id, slot.running.input)
    }
    if (this.immediate || typeof requestAnimationFrame === 'undefined') send()
    else this.frames.set(id, requestAnimationFrame(() => {
      this.frames.delete(id)
      this.timers.set(id, setTimeout(send, 0))
    }))
  }

  release(key: string): void {
    const slot = this.slots.get(key)
    if (slot === undefined) return
    for (const [id, pending] of this.pending) {
      if (pending !== slot) continue
      const frame = this.frames.get(id)
      if (frame !== undefined) cancelAnimationFrame(frame)
      const timer = this.timers.get(id)
      if (timer !== undefined) clearTimeout(timer)
      this.frames.delete(id)
      this.timers.delete(id)
      this.pending.delete(id)
      this.worker?.postMessage({ id, cancel: true })
    }
    slot.settle?.()
    this.slots.delete(key)
    if (this.slots.size === 0) this.dispose()
    else if (slot.desired.input.document !== undefined) this.releaseUnusedLineage(slot.desired.input.document.lineage)
  }

  private releaseUnusedLineage(lineage: string): void {
    if (this.worker !== undefined && ![...this.slots.values()].some((slot) => slot.desired.input.document?.lineage === lineage)) {
      this.sender.release(this.worker, lineage)
    }
  }

  dispose(): void {
    if (this.worker !== undefined) {
      this.worker.onmessage = null
      this.worker.onerror = null
      this.worker.terminate()
    }
    this.worker = undefined
    this.received = undefined
    this.sender = new WorkflowWorkerSender()
    for (const frame of this.frames.values()) cancelAnimationFrame(frame)
    for (const timer of this.timers.values()) clearTimeout(timer)
    this.frames.clear()
    this.timers.clear()
    for (const slot of this.slots.values()) slot.settle?.()
    this.slots.clear()
    this.pending.clear()
  }
}
