import type { NodeSchema, WorkflowDocument } from '@dinkster/core'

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
}
const same = <Input extends ViewInput>(a: Request<Input> | undefined, b: Request<Input>): boolean => a !== undefined &&
  a.input.document === b.input.document && a.input.schemas === b.input.schemas && a.signature === b.signature

/** One running evaluation per view; newer snapshots replace queued work. */
export class WorkflowViewWorker<Input extends ViewInput, Result> {
  private worker: Worker | undefined
  private nextId = 0
  private readonly slots = new Map<string, Slot<Input, Result>>()
  private readonly pending = new Map<number, Slot<Input, Result>>()

  constructor(private readonly spawn: () => Worker, private readonly evaluate: (input: Input, read?: (query: ViewRead) => unknown) => Result,
    private readonly changed: () => void) {}

  snapshot(key: string, input: Input, signature: string, read?: (query: ViewRead) => unknown): { readonly result: Result | undefined; readonly pending: boolean } {
    if (typeof Worker === 'undefined') return { result: this.evaluate(input, read), pending: false }
    const desired = { input, signature, read }
    let slot = this.slots.get(key)
    if (slot === undefined) {
      slot = { desired, running: undefined, completed: undefined, result: undefined }
      this.slots.set(key, slot)
    }
    slot.desired = desired
    if (!same(slot.completed, desired) && slot.running === undefined) this.start(slot)
    return { result: slot.result, pending: !same(slot.completed, desired) }
  }

  private start(slot: Slot<Input, Result>): void {
    if (this.worker === undefined) {
      this.worker = this.spawn()
      this.worker.onmessage = ({ data }: MessageEvent<{ id: number; result?: Result; error?: string; reads?: readonly ViewRead[] }>) => {
        const slot = this.pending.get(data.id)
        if (slot === undefined) return
        if (data.reads !== undefined) {
          this.worker!.postMessage({ id: data.id, answers: new Map(data.reads.map((query) => [query.key, slot.running!.read?.(query)])) })
          return
        }
        this.pending.delete(data.id)
        const finished = slot.running!
        slot.running = undefined
        if (!same(finished, slot.desired)) {
          this.start(slot)
          return
        }
        if (data.result !== undefined) {
          slot.result = data.result
          slot.completed = finished
          this.changed()
        } else console.error('Workflow view evaluation failed', data.error)
      }
      this.worker.onerror = () => this.dispose()
    }
    const id = ++this.nextId
    slot.running = slot.desired
    this.pending.set(id, slot)
    this.worker.postMessage({ id, input: slot.running.input })
  }

  dispose(): void {
    this.worker?.terminate()
    this.worker = undefined
    this.slots.clear()
    this.pending.clear()
  }
}
