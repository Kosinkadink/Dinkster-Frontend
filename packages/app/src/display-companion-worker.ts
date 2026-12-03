import type { CompanionSourceMap } from '@dinkster/core'
import { displayCompanionSources, type DisplayCompanionInput, type DisplayCompanionSnapshot } from './display-companion-sources.js'

interface Request {
  readonly input: DisplayCompanionInput
  readonly signature: string
}
interface Slot {
  desired: Request
  running: Request | undefined
  completed: Request | undefined
  sources: CompanionSourceMap
}
const same = (a: Request | undefined, b: Request): boolean => a !== undefined &&
  a.input.document === b.input.document && a.input.schemas === b.input.schemas && a.signature === b.signature

/** One running evaluation per view; newer snapshots replace queued work. */
export class DisplayCompanionWorker {
  private worker: Worker | undefined
  private nextId = 0
  private readonly slots = new Map<string, Slot>()
  private readonly pending = new Map<number, Slot>()

  constructor(private readonly changed: () => void) {}

  snapshot(key: string, input: DisplayCompanionInput): DisplayCompanionSnapshot {
    if (typeof Worker === 'undefined') return { sources: displayCompanionSources(input), pending: false }
    const signature = JSON.stringify([input.instancePath, input.def,
      input.automaticValues === undefined ? null : [...input.automaticValues].map(([id, values]) => [id, [...values]])])
    const desired = { input, signature }
    let slot = this.slots.get(key)
    if (slot === undefined) {
      slot = { desired, running: undefined, completed: undefined, sources: new Map() }
      this.slots.set(key, slot)
    }
    slot.desired = desired
    if (!same(slot.completed, desired) && slot.running === undefined) this.start(slot)
    return { sources: slot.sources, pending: !same(slot.completed, desired) }
  }

  private start(slot: Slot): void {
    if (this.worker === undefined) {
      this.worker = new Worker(new URL('./display-companion-worker-entry.ts', import.meta.url), { type: 'module' })
      this.worker.onmessage = ({ data }: MessageEvent<{ id: number; sources?: CompanionSourceMap; error?: string }>) => {
        const slot = this.pending.get(data.id)
        if (slot === undefined) return
        this.pending.delete(data.id)
        const finished = slot.running!
        slot.running = undefined
        if (!same(finished, slot.desired)) {
          this.start(slot)
          return
        }
        if (data.sources !== undefined) {
          slot.sources = data.sources
          slot.completed = finished
          this.changed()
        } else console.error('Companion evaluation failed', data.error)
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
