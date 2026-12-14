import {
  computeWorkflowMinimapSummary,
  computeWorkflowModelRequirements,
  type WorkflowMinimapSummary,
  type WorkflowSummaryRequest,
  type WorkflowSummaryResponse,
} from './workflow-summary-compute.js'
import type { ModelDownloadRequirement } from '@dinkster/client'

const MAX_WORKER_CACHE = 256
const minimapCache = new Map<string, WorkflowMinimapSummary>()
const modelsCache = new Map<string, readonly ModelDownloadRequirement[]>()

function remember<T>(cache: Map<string, T>, key: string | undefined, value: T): T {
  if (key !== undefined) {
    cache.delete(key)
    cache.set(key, value)
    while (cache.size > MAX_WORKER_CACHE) {
      const oldest = cache.keys().next().value
      if (oldest === undefined) break
      cache.delete(oldest)
    }
  }
  return value
}

self.addEventListener('message', (event: MessageEvent<WorkflowSummaryRequest>) => {
  const req = event.data
  try {
    if (req.kind === 'minimap') {
      const cached = req.cacheKey !== undefined ? minimapCache.get(req.cacheKey) : undefined
      const result =
        cached ??
        remember(minimapCache, req.cacheKey, computeWorkflowMinimapSummary(req.document, req.resolver))
      const reply: WorkflowSummaryResponse = { id: req.id, ok: true, result }
      self.postMessage(reply)
    } else {
      const cached = req.cacheKey !== undefined ? modelsCache.get(req.cacheKey) : undefined
      const result =
        cached ??
        remember(
          modelsCache,
          req.cacheKey,
          computeWorkflowModelRequirements(req.document, req.resolver, req.lookupAnswers),
        )
      const reply: WorkflowSummaryResponse = { id: req.id, ok: true, result }
      self.postMessage(reply)
    }
  } catch (error) {
    const reply: WorkflowSummaryResponse = {
      id: req.id,
      ok: false,
      error: error instanceof Error ? error.message : String(error),
    }
    self.postMessage(reply)
  }
})
