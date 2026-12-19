import type { SchemaResolver, WorkflowDocument } from '@dinkster/core'
import type { ModelDownloadRequirement } from '@dinkster/client'
import {
  computeWorkflowMinimapSummary,
  computeWorkflowModelRequirements,
  extractSchemasForDocument,
  type LookupAnswers,
  type WorkflowMinimapSummary,
  type WorkflowSummaryRequest,
  type WorkflowSummaryResponse,
} from './workflow-summary-compute.js'

export type { WorkflowMinimapSummary } from './workflow-summary-compute.js'

const MAX_SUMMARY_CACHE = 512

let nextObjectTag = 0
const objectTags = new WeakMap<object, number>()
function tagOf(target: object): number {
  let tag = objectTags.get(target)
  if (tag === undefined) {
    tag = ++nextObjectTag
    objectTags.set(target, tag)
  }
  return tag
}

function lruSet<T>(cache: Map<string, T>, key: string, value: T): void {
  cache.delete(key)
  cache.set(key, value)
  while (cache.size > MAX_SUMMARY_CACHE) {
    const oldest = cache.keys().next().value
    if (oldest === undefined) break
    cache.delete(oldest)
  }
}

export class WorkflowSummaryClient {
  private worker: Worker | undefined
  private workerFailed = false
  private nextId = 0
  private readonly pending = new Map<
    number,
    {
      readonly resolve: (value: unknown) => void
      readonly reject: (reason: unknown) => void
    }
  >()
  private readonly minimapCache = new Map<string, WorkflowMinimapSummary>()
  private readonly minimapInFlight = new Map<string, Promise<WorkflowMinimapSummary>>()
  private readonly modelsCache = new Map<string, readonly ModelDownloadRequirement[]>()
  private readonly modelsInFlight = new Map<string, Promise<readonly ModelDownloadRequirement[]>>()

  constructor(private readonly spawn?: (() => Worker) | undefined) {}

  private ensureWorker(): Worker | undefined {
    if (this.workerFailed) return undefined
    if (this.worker !== undefined) return this.worker
    if (this.spawn === undefined && typeof Worker !== 'function') return undefined
    try {
      const created =
        this.spawn !== undefined
          ? this.spawn()
          : new Worker(new URL('./workflow-summary-worker-entry.ts', import.meta.url), {
              type: 'module',
            })
      created.addEventListener('message', (event: MessageEvent<WorkflowSummaryResponse>) => {
        const reply = event.data
        const entry = this.pending.get(reply.id)
        if (!entry) return
        this.pending.delete(reply.id)
        if (reply.ok) entry.resolve(reply.result)
        else entry.reject(new Error(reply.error))
      })
      created.addEventListener('error', () => {
        this.failWorker(new Error('Workflow summary worker failed'))
      })
      this.worker = created
      return created
    } catch {
      this.workerFailed = true
      return undefined
    }
  }

  private failWorker(error: Error): void {
    this.workerFailed = true
    this.worker?.terminate()
    this.worker = undefined
    for (const entry of this.pending.values()) entry.reject(error)
    this.pending.clear()
  }

  dispose(): void {
    this.worker?.terminate()
    this.worker = undefined
    for (const entry of this.pending.values()) {
      entry.reject(new Error('Workflow summary worker disposed'))
    }
    this.pending.clear()
    this.minimapInFlight.clear()
    this.modelsInFlight.clear()
  }

  cachedMinimap(
    document: WorkflowDocument,
    resolve: SchemaResolver,
    digest?: string,
  ): WorkflowMinimapSummary | undefined {
    const key = `${digest ?? `doc:${tagOf(document)}`}:res:${tagOf(resolve as unknown as object)}`
    return this.minimapCache.get(key)
  }

  summarizeMinimap(
    document: WorkflowDocument,
    resolve: SchemaResolver,
    options?: { readonly digest?: string | undefined },
  ): Promise<WorkflowMinimapSummary> {
    const key = `${options?.digest ?? `doc:${tagOf(document)}`}:res:${tagOf(resolve as unknown as object)}`
    const hit = this.minimapCache.get(key)
    if (hit !== undefined) return Promise.resolve(hit)
    const active = this.minimapInFlight.get(key)
    if (active !== undefined) return active

    const resolver = extractSchemasForDocument(document, resolve)
    const worker = this.ensureWorker()
    const run =
      worker === undefined
        ? Promise.resolve().then(() => computeWorkflowMinimapSummary(document, resolver))
        : new Promise<WorkflowMinimapSummary>((res, rej) => {
            const id = ++this.nextId
            this.pending.set(id, {
              resolve: res as (value: unknown) => void,
              reject: rej,
            })
            const msg: WorkflowSummaryRequest = {
              id,
              kind: 'minimap',
              cacheKey: key,
              document,
              resolver,
            }
            worker.postMessage(msg)
          }).catch(() => computeWorkflowMinimapSummary(document, resolver))

    const tracked = run
      .then((summary) => {
        lruSet(this.minimapCache, key, summary)
        return summary
      })
      .finally(() => {
        this.minimapInFlight.delete(key)
      })
    this.minimapInFlight.set(key, tracked)
    return tracked
  }

  summarizeModels(
    document: WorkflowDocument,
    resolve: SchemaResolver,
    lookupAnswers: LookupAnswers,
    options?: { readonly digest?: string | undefined; readonly lookupKey?: string | undefined },
  ): Promise<readonly ModelDownloadRequirement[]> {
    const lookupPart = options?.lookupKey ?? `lk:${tagOf(lookupAnswers as unknown as object)}`
    const key = `${options?.digest ?? `doc:${tagOf(document)}`}:res:${tagOf(resolve as unknown as object)}:${lookupPart}`
    const hit = this.modelsCache.get(key)
    if (hit !== undefined) return Promise.resolve(hit)
    const active = this.modelsInFlight.get(key)
    if (active !== undefined) return active

    const resolver = extractSchemasForDocument(document, resolve)
    const worker = this.ensureWorker()
    const run =
      worker === undefined
        ? Promise.resolve().then(() =>
            computeWorkflowModelRequirements(document, resolver, lookupAnswers),
          )
        : new Promise<readonly ModelDownloadRequirement[]>((res, rej) => {
            const id = ++this.nextId
            this.pending.set(id, {
              resolve: res as (value: unknown) => void,
              reject: rej,
            })
            const msg: WorkflowSummaryRequest = {
              id,
              kind: 'models',
              cacheKey: key,
              document,
              resolver,
              lookupAnswers,
            }
            worker.postMessage(msg)
          }).catch(() => computeWorkflowModelRequirements(document, resolver, lookupAnswers))

    const tracked = run
      .then((models) => {
        lruSet(this.modelsCache, key, models)
        return models
      })
      .finally(() => {
        this.modelsInFlight.delete(key)
      })
    this.modelsInFlight.set(key, tracked)
    return tracked
  }
}

let defaultSummaryWorker: WorkflowSummaryClient | undefined
export function sharedWorkflowSummaryWorker(): WorkflowSummaryClient {
  defaultSummaryWorker ??= new WorkflowSummaryClient()
  return defaultSummaryWorker
}
