import { createSignal, type ElaborateOptions, type FileFactName } from '@dinkster/core'
import { requestWithDeadline } from '@dinkster/client'
import { invalidatePageReads, retainedPageValue, sharedPageRead } from '@dinkster/ui'
import { failureMessage } from './request-failure.js'

type NumericFacts = NonNullable<ReturnType<NonNullable<ElaborateOptions['fileFacts']>>>
interface FactsAnswer {
  readonly facts: NumericFacts
  readonly reason?: string
}
interface Entry {
  readonly controller: AbortController
  readonly completion: Promise<void>
  reading: boolean
  available: boolean
  facts?: NumericFacts
  reason?: string
}

/** Authorized answers belong to one backend and one explicit asset scope. */
export class FileFacts {
  readonly generation = createSignal(0)
  private readonly entries = new Map<string, Entry>()
  private active = false
  private availabilityRead: AbortController | undefined
  private availabilityRequested = false

  constructor(private readonly fetchMetadata: (digest: string, signal: AbortSignal) => Promise<unknown>) {}

  /** Elaboration only reads; the host schedules requests separately. */
  readonly read: NonNullable<ElaborateOptions['fileFacts']> = (digest) => {
    const entry = this.entries.get(digest)
    return this.active && entry?.available ? entry.facts : undefined
  }

  /** Display may keep immutable content facts; execution uses read and snapshot. */
  readonly displayRead: NonNullable<ElaborateOptions['fileFacts']> = (digest) =>
    this.read(digest) ?? retainedPageValue<FactsAnswer>({ retained: { owner: this, key: digest } })?.facts

  snapshot(): NonNullable<ElaborateOptions['fileFacts']> {
    const facts = new Map(this.active ? [...this.entries].map(([digest, entry]) => [digest, entry.available ? entry.facts : undefined]) : [])
    return (digest) => facts.get(digest)
  }

  reason(digest: string): string | undefined {
    return this.active ? this.entries.get(digest)?.reason : undefined
  }

  isReading(digest: string): boolean {
    return this.active && this.entries.get(digest)?.reading === true
  }

  /** Retry only this file; concurrent requests still share the same read. */
  retry(digest: string): Promise<void> {
    const previous = this.entries.get(digest)
    if (previous !== undefined && !previous.reading) {
      previous.controller.abort()
      this.entries.delete(digest)
    }
    return this.ensure(digest)
  }

  ensure(digest: string): Promise<void> {
    if (!this.active) return Promise.resolve()
    const previous = this.entries.get(digest)
    if (previous !== undefined) return previous.completion
    const controller = new AbortController()
    // Publish the entry before the transport can complete or another consumer asks.
    const entry: Entry = {
      controller,
      reading: true,
      available: true,
      completion: Promise.resolve().then(async () => {
        try {
          const answer = await sharedPageRead(this, digest, async (): Promise<FactsAnswer> => {
            const payload = await requestWithDeadline((signal) => this.fetchMetadata(digest, signal), undefined, controller.signal)
            controller.signal.throwIfAborted()
            if (payload === undefined) throw new Error('The engine could not read this file.')
            if (typeof payload !== 'object' || payload === null || Array.isArray(payload)) throw new Error('The engine returned invalid file facts.')
            const envelope = payload as Record<string, unknown>
            const metadata = envelope['metadata']
            if (envelope['digest'] !== digest || typeof metadata !== 'object' || metadata === null || Array.isArray(metadata)) {
              throw new Error('The engine returned invalid file facts.')
            }
            const source = metadata as Record<string, unknown>
            const raw = source['facts']
            const facts: Partial<Record<FileFactName, number>> = {}
            if (raw !== undefined) {
              if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) throw new Error('The engine returned invalid file facts.')
              for (const key of ['width', 'height', 'frames', 'fps', 'duration', 'tickRate', 'startTime', 'unevenFrames'] as const) {
                const value = (raw as Record<string, unknown>)[key]
                if (value === undefined) continue
                if (
                  typeof value !== 'number' ||
                  !Number.isFinite(value) ||
                  (value < 0 && key !== 'startTime') ||
                  ((key === 'width' || key === 'height' || key === 'frames' || key === 'unevenFrames') && !Number.isSafeInteger(value))
                ) {
                  throw new Error('The engine returned invalid file facts.')
                }
                facts[key] = value
              }
            }
            if (source['factsError'] !== undefined && typeof source['factsError'] !== 'string')
              throw new Error('The engine returned invalid file facts.')
            return { facts: Object.freeze(facts), ...(typeof source['factsError'] === 'string' ? { reason: source['factsError'] } : {}) }
          })()
          if (this.entries.get(digest) !== entry || controller.signal.aborted) return
          entry.facts = answer.facts
          if (answer.reason !== undefined) entry.reason = answer.reason
        } catch (error) {
          if (controller.signal.aborted || this.entries.get(digest) !== entry) return
          entry.reason = failureMessage(error, error instanceof Error ? error.message : 'The engine could not read this file.')
        }
        if (this.entries.get(digest) === entry) {
          entry.reading = false
          this.generation.update((value) => value + 1)
        }
      }),
    }
    this.entries.set(digest, entry)
    this.generation.update((value) => value + 1)
    return entry.completion
  }

  /** Mount changes retire permission to execute, not facts about immutable content. */
  recheckAvailability(check: (digests: readonly string[], signal: AbortSignal) => Promise<readonly string[]>): Promise<void> {
    this.availabilityRead?.abort()
    this.availabilityRead = undefined
    for (const [digest, entry] of this.entries) {
      if (entry.reading) {
        entry.controller.abort()
        this.entries.delete(digest)
      } else entry.available = false
    }
    invalidatePageReads(this, true)
    this.generation.update((value) => value + 1)
    return this.retryAvailable(check)
  }

  /** Scan answers restore held facts or retry unknown metadata after confirming bytes. */
  async retryAvailable(check: (digests: readonly string[], signal: AbortSignal) => Promise<readonly string[]>): Promise<void> {
    if (!this.active) return
    if (this.availabilityRead !== undefined) {
      this.availabilityRequested = true
      return
    }
    this.availabilityRequested = false
    const candidates = new Map([...this.entries].filter(([, entry]) => (entry.facts === undefined || !entry.available) && !entry.reading))
    if (candidates.size === 0) return
    const controller = new AbortController()
    this.availabilityRead = controller
    try {
      const available = await requestWithDeadline((signal) => check([...candidates.keys()], signal), undefined, controller.signal)
      if (controller.signal.aborted) return
      const confirmed = new Set(available.filter((digest) => candidates.has(digest) && this.entries.get(digest) === candidates.get(digest)))
      let restored = false
      for (const digest of confirmed) {
        const entry = candidates.get(digest)!
        if (!entry.available && entry.facts !== undefined) {
          entry.available = true
          restored = true
        }
      }
      this.retryUnknown(confirmed)
      if (restored) this.generation.update((value) => value + 1)
    } catch {
      // An unanswered availability check does not replace the last metadata answer.
    } finally {
      if (this.availabilityRead === controller) {
        this.availabilityRead = undefined
        if (this.availabilityRequested) await this.retryAvailable(check)
      }
    }
  }

  /** New files can satisfy failed reads without changing facts for immutable content. */
  retryUnknown(digests?: ReadonlySet<string>): boolean {
    let changed = false
    for (const [digest, entry] of this.entries) {
      if (digests !== undefined && !digests.has(digest)) continue
      if (entry.facts !== undefined || entry.reading) continue
      entry.controller.abort()
      this.entries.delete(digest)
      changed = true
    }
    if (changed) {
      invalidatePageReads(this, true)
      this.generation.update((value) => value + 1)
    }
    return changed
  }

  /** A connection gap pauses execution reads, not immutable facts already answered. */
  setActive(active: boolean): void {
    if (this.active === active) return
    this.active = active
    this.availabilityRead?.abort()
    this.availabilityRead = undefined
    for (const [digest, entry] of this.entries) {
      if (entry.facts !== undefined && !entry.reading) continue
      entry.controller.abort()
      this.entries.delete(digest)
    }
    invalidatePageReads(this, true)
    this.generation.update((value) => value + 1)
  }

  /** Authority changes retire answers; display may retain the previous content facts. */
  reset(active = this.active, retainDisplay = false): void {
    this.active = active
    this.availabilityRead?.abort()
    this.availabilityRead = undefined
    for (const entry of this.entries.values()) entry.controller.abort()
    this.entries.clear()
    invalidatePageReads(this, retainDisplay)
    this.generation.update((value) => value + 1)
  }
}
