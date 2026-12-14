import { workflowScenes, type WorkflowSceneKeeps, type WorkflowScenesInput } from './workflow-scenes.js'
import { WorkflowSceneSender } from './workflow-scene-transfer.js'
import type { ViewRead } from './workflow-view-worker.js'
import { WorkflowWorkerReceiver, type WorkflowWorkerSnapshot } from './workflow-worker-snapshot.js'
import { registerCatalog } from '@dinkster/core'
import { replacementInputType, type ReplacementSocket } from '@dinkster/canvas'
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
// The last pictures built here keep their type solver, so a socket's replacement type is
// worked out when a wire asks for it and never for every socket ahead of time.
let built: { readonly id: number; readonly result: ReturnType<typeof workflowScenes> } | undefined
// What the last complete pictures remembered. A picture built before every answer arrived is never remembered.
let kept: WorkflowSceneKeeps['prior'] = new Map()
self.onmessage = ({ data }: MessageEvent<{ id: number; answers?: ReadonlyMap<string, unknown>; cancel?: boolean; ask?: number;
  question?: { readonly sockets: readonly ReplacementSocket[] } } & Partial<WorkflowWorkerSnapshot<WorkflowScenesInput>>>) => {
  if (data.ask !== undefined) {
    let answer: unknown
    try {
      const nodes = built?.id === data.id ? built.result[0]?.scene.nodes : undefined
      answer = nodes && data.question?.sockets.map((socket) => {
        const node = nodes.find((candidate) => candidate.id === socket.node)
        return node && replacementInputType(node, socket.port, socket.replaceBinding)
      })
    } catch { answer = undefined }
    self.postMessage({ id: data.id, ask: data.ask, answer })
    return
  }
  try {
    if (data.releaseLineage !== undefined) {
      for (const id of snapshots.release(data.releaseLineage, pending)) self.postMessage({ id, error: 'Workflow closed' })
      scenes = new WorkflowSceneSender()
      built = undefined
      kept = new Map()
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
        kept = new Map()
        widgetMeasureAnswers.clear()
        cachedWidgetMeasureKey = input.widgetMeasureKey
      }
      pending.set(data.id, { input, answers: new Map(), facts: new Map() })
    }
    const task = pending.get(data.id)
    if (task === undefined) return
    snapshots.activate(task.input)
    if ([...(data.answers?.keys() ?? [])].some((key) => key.startsWith('["file",'))) task.facts.clear()
    for (const [key, answer] of data.answers ?? []) {
      task.answers.set(key, answer)
      if (key.startsWith('["measure",')) {
        // A kept node no longer asks for its sizes, so a cleared answer could not be given to a from-nothing build of it.
        if (measureAnswers.size >= 16384) { measureAnswers.clear(); kept = new Map() }
        measureAnswers.set(key, answer)
      } else if (task.input.widgetMeasureKey !== undefined &&
        (key.startsWith('["widgetMeasure",') || key.startsWith('["representations",') || key.startsWith('["unavailable",'))) {
        if (widgetMeasureAnswers.size >= 4096) { widgetMeasureAnswers.clear(); kept = new Map() }
        widgetMeasureAnswers.set(key, answer)
      }
    }
    const missing = new Map<string, ViewRead>()
    const requested = new Map<string, ViewRead>()
    // Widget sizes are only known to be unchanged while the page names what they depend on.
    const keeps = task.input.widgetMeasureKey === undefined || task.input.widgetMeasureKey !== cachedWidgetMeasureKey ? undefined
      : { prior: kept, next: new Map(kept), answered: (key: string) => task.answers.has(key) }
    const result = workflowScenes(task.input, (query) => {
      if (query.method === 'measure' && measureAnswers.has(query.key)) return measureAnswers.get(query.key)
      if (task.input.widgetMeasureKey !== undefined && WIDGET_MEASURE_METHODS.has(query.method) && widgetMeasureAnswers.has(query.key)) {
        return widgetMeasureAnswers.get(query.key)
      }
      requested.set(query.key, query)
      if (!task.answers.has(query.key)) missing.set(query.key, query)
      return task.answers.get(query.key)
    }, task.facts, keeps)
    if (missing.size > 0) self.postMessage({ id: data.id, reads: [...missing.values()] })
    else {
      pending.delete(data.id)
      built = { id: data.id, result }
      // A graph no longer in the workflow would otherwise keep its last solve, and through it a whole document, for good.
      if (keeps !== undefined) kept = new Map([...keeps.next].filter(([graphId]) => Object.hasOwn(task.input.document.graphs, graphId)))
      self.postMessage({ id: data.id, result: scenes.send(result), dependencies: [...requested.values()] })
    }
  } catch (error) {
    scenes = new WorkflowSceneSender()
    kept = new Map()
    pending.delete(data.id)
    self.postMessage({ id: data.id, error: error instanceof Error ? error.message : String(error) })
  }
}
self.postMessage({ ready: true })
