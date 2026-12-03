import { workflowScenes, type WorkflowScenesInput } from './workflow-scenes.js'
import type { ViewRead } from './workflow-view-worker.js'
import { registerCatalog } from '@dinkster/core'
import english from './locales/en.json'
import chinese from './locales/zh.json'

registerCatalog('en', english)
registerCatalog('zh', chinese)

const pending = new Map<number, { readonly input: WorkflowScenesInput; readonly answers: Map<string, unknown> }>()
self.onmessage = ({ data }: MessageEvent<{ id: number; input?: WorkflowScenesInput; answers?: ReadonlyMap<string, unknown> }>) => {
  try {
    if (data.input !== undefined) pending.set(data.id, { input: data.input, answers: new Map() })
    const task = pending.get(data.id)
    if (task === undefined) return
    for (const [key, answer] of data.answers ?? []) task.answers.set(key, answer)
    const missing = new Map<string, ViewRead>()
    const result = workflowScenes(task.input, (query) => {
      if (!task.answers.has(query.key)) missing.set(query.key, query)
      return task.answers.get(query.key)
    })
    if (missing.size > 0) self.postMessage({ id: data.id, reads: [...missing.values()] })
    else {
      pending.delete(data.id)
      self.postMessage({ id: data.id, result })
    }
  } catch (error) {
    pending.delete(data.id)
    self.postMessage({ id: data.id, error: error instanceof Error ? error.message : String(error) })
  }
}
