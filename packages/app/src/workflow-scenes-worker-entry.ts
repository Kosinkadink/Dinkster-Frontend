import { workflowScenes, type WorkflowScenesInput } from './workflow-scenes.js'
import { WorkflowSceneSender } from './workflow-scene-transfer.js'
import type { ViewRead } from './workflow-view-worker.js'
import { WorkflowWorkerReceiver, type WorkflowWorkerSnapshot } from './workflow-worker-snapshot.js'
import { registerCatalog } from '@dinkster/core'
import { withReplacementInputTypes } from '@dinkster/canvas'
import english from './locales/en.json'
import chinese from './locales/zh.json'

registerCatalog('en', english)
registerCatalog('zh', chinese)

const pending = new Map<number, { readonly input: WorkflowScenesInput; readonly answers: Map<string, unknown>;
  readonly facts: NonNullable<Parameters<typeof workflowScenes>[2]> }>()
const measureAnswers = new Map<string, unknown>()
const widgetMeasureAnswers = new Map<string, unknown>()
let cachedWidgetMeasureKey: string | undefined
const WIDGET_MEASURE_METHODS = new Set(['widgetMeasure', 'representations', 'unavailable'])
const snapshots = new WorkflowWorkerReceiver()
let scenes = new WorkflowSceneSender()
let previousReads: { readonly lineage: string; readonly reads: readonly ViewRead[] } | undefined
self.onmessage = ({ data }: MessageEvent<{ id: number; answers?: ReadonlyMap<string, unknown>; cancel?: boolean } & Partial<WorkflowWorkerSnapshot<WorkflowScenesInput>>>) => {
  try {
    if (data.releaseLineage !== undefined) {
      for (const id of snapshots.release(data.releaseLineage, pending)) self.postMessage({ id, error: 'Workflow closed' })
      if (previousReads?.lineage === data.releaseLineage) previousReads = undefined
      scenes = new WorkflowSceneSender()
      self.postMessage({ id: 0, reset: true })
      return
    }
    if (data.cancel) {
      pending.delete(data.id)
      return
    }
    if (data.input !== undefined) {
      const input = snapshots.receive(data as WorkflowWorkerSnapshot<WorkflowScenesInput>)
      if (input.widgetMeasureKey !== cachedWidgetMeasureKey) {
        widgetMeasureAnswers.clear()
        cachedWidgetMeasureKey = input.widgetMeasureKey
      }
      pending.set(data.id, { input, answers: new Map(), facts: new Map() })
      // Refresh dependencies before deriving. Keeping the questions, not their
      // answers, avoids a speculative scene built with missing host facts.
      if (previousReads?.lineage === input.document.lineage && previousReads.reads.length > 0) {
        self.postMessage({ id: data.id, reads: previousReads.reads })
        return
      }
    }
    const task = pending.get(data.id)
    if (task === undefined) return
    snapshots.activate(task.input.document)
    if ([...(data.answers?.keys() ?? [])].some((key) => key.startsWith('["file",'))) task.facts.clear()
    for (const [key, answer] of data.answers ?? []) {
      task.answers.set(key, answer)
      if (key.startsWith('["measure",')) {
        if (measureAnswers.size >= 16384) measureAnswers.clear()
        measureAnswers.set(key, answer)
      } else if (task.input.widgetMeasureKey !== undefined &&
        (key.startsWith('["widgetMeasure",') || key.startsWith('["representations",') || key.startsWith('["unavailable",'))) {
        if (widgetMeasureAnswers.size >= 4096) widgetMeasureAnswers.clear()
        widgetMeasureAnswers.set(key, answer)
      }
    }
    const missing = new Map<string, ViewRead>()
    const requested = new Map<string, ViewRead>()
    const result = workflowScenes(task.input, (query) => {
      if (query.method === 'measure' && measureAnswers.has(query.key)) return measureAnswers.get(query.key)
      if (task.input.widgetMeasureKey !== undefined && WIDGET_MEASURE_METHODS.has(query.method) && widgetMeasureAnswers.has(query.key)) {
        return widgetMeasureAnswers.get(query.key)
      }
      requested.set(query.key, query)
      if (!task.answers.has(query.key)) missing.set(query.key, query)
      return task.answers.get(query.key)
    }, task.facts)
    const transferable = missing.size > 0 ? result : result.map((entry) => ({ ...entry, scene: withReplacementInputTypes(entry.scene) }))
    if (missing.size > 0) self.postMessage({ id: data.id, reads: [...missing.values()] })
    else {
      previousReads = { lineage: task.input.document.lineage, reads: [...requested.values()] }
      pending.delete(data.id)
      self.postMessage({ id: data.id, result: scenes.send(transferable) })
    }
  } catch (error) {
    previousReads = undefined
    scenes = new WorkflowSceneSender()
    pending.delete(data.id)
    self.postMessage({ id: data.id, error: error instanceof Error ? error.message : String(error) })
  }
}
