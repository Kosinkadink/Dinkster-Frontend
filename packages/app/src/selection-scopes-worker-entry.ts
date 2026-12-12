import { registerCatalog } from '@dinkster/core'
import { selectionExecutionScopes, type SelectionScopesInput } from './selection-execution-scopes.js'
import type { ViewRead } from './workflow-view-worker.js'
import { WorkflowWorkerReceiver, type WorkflowWorkerSnapshot } from './workflow-worker-snapshot.js'
import english from './locales/en.json'
import chinese from './locales/zh.json'

registerCatalog('en', english)
registerCatalog('zh', chinese)
const pending = new Map<number, { readonly input: SelectionScopesInput; readonly answers: Map<string, unknown> }>()
const snapshots = new WorkflowWorkerReceiver()
self.onmessage = ({ data }: MessageEvent<{ id: number; answers?: ReadonlyMap<string, unknown>; cancel?: boolean } & Partial<WorkflowWorkerSnapshot<SelectionScopesInput>>>) => {
  try {
    if (data.releaseLineage !== undefined) {
      for (const id of snapshots.release(data.releaseLineage, pending)) self.postMessage({ id, error: 'Workflow closed' })
      return
    }
    if (data.cancel) { pending.delete(data.id); return }
    if (data.input !== undefined) pending.set(data.id, { input: snapshots.receive(data as WorkflowWorkerSnapshot<SelectionScopesInput>), answers: new Map() })
    const task = pending.get(data.id)
    if (task === undefined) return
    snapshots.activate(task.input)
    for (const [key, answer] of data.answers ?? []) task.answers.set(key, answer)
    const missing = new Map<string, ViewRead>()
    const scopes = selectionExecutionScopes(task.input, (query) => {
      if (!task.answers.has(query.key)) missing.set(query.key, query)
      return task.answers.get(query.key)
    })
    if (missing.size > 0) self.postMessage({ id: data.id, reads: [...missing.values()] })
    else {
      pending.delete(data.id)
      // The directed analysis contains a function; previews only need scopes and reasons.
      const { analysis: _analysis, ...result } = scopes ?? { analysis: undefined }
      self.postMessage({ id: data.id, result })
    }
  } catch (error) {
    pending.delete(data.id)
    self.postMessage({ id: data.id, error: error instanceof Error ? error.message : String(error) })
  }
}
self.postMessage({ ready: true })
