import { registerCatalog } from '@dinkster/core'
import { workflowCommand, type WorkflowCommandInput } from './workflow-command.js'
import type { ViewRead } from './workflow-view-worker.js'
import { WorkflowWorkerReceiver, type WorkflowWorkerSnapshot } from './workflow-worker-snapshot.js'
import english from './locales/en.json'
import chinese from './locales/zh.json'

registerCatalog('en', english)
registerCatalog('zh', chinese)

const pending = new Map<number, { readonly input: WorkflowCommandInput; readonly answers: Map<string, unknown> }>()
const measureAnswers = new Map<string, unknown>()
const snapshots = new WorkflowWorkerReceiver()
let running = Promise.resolve()
self.onmessage = ({ data }: MessageEvent<{ id: number; answers?: ReadonlyMap<string, unknown> } & Partial<WorkflowWorkerSnapshot<WorkflowCommandInput>>>) => {
  running = running.then(async () => {
    try {
      if (data.releaseLineage !== undefined) {
        for (const id of snapshots.release(data.releaseLineage, pending)) self.postMessage({ id, error: 'Workflow closed' })
        return
      }
      if (data.input !== undefined) pending.set(data.id, { input: snapshots.receive(data as WorkflowWorkerSnapshot<WorkflowCommandInput>), answers: new Map() })
      const task = pending.get(data.id)
      if (task === undefined) return
      snapshots.activate(task.input.document)
      for (const [key, answer] of data.answers ?? []) {
        task.answers.set(key, answer)
        if (key.startsWith('["measure",')) {
          if (measureAnswers.size >= 16384) measureAnswers.clear()
          measureAnswers.set(key, answer)
        }
      }
      const missing = new Map<string, ViewRead>()
      const result = await workflowCommand(task.input, (query) => {
        if (query.method === 'measure' && measureAnswers.has(query.key)) return measureAnswers.get(query.key)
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
  })
}
