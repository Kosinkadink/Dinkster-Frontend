import { replacementInputType, type ReplacementSocket } from '@dinkster/canvas'
import { lookupArgsJson } from '@dinkster/client'
import { registerCatalog, setLocale, type ActionViewHost } from '@dinkster/core'
import {
  availabilityStands,
  liveRecipe,
  type AvailabilityStandsInput,
  type KeptLiveRecipe,
  type LiveRecipeInput,
} from './selection-execution-scopes.js'
import { scanWorkflowProblems, type ProblemScanKeep } from './workflow-problem-scan.js'
import { workflowScenes, type WorkflowSceneKeeps, type WorkflowScenesInput } from './workflow-scenes.js'
import { WorkflowSceneSender } from './workflow-scene-transfer.js'
import { WORKFLOW_PRIORITY_DISPLAYED_SCENE, type WorkflowProblemTaskInput, type WorkflowTaskKind } from './workflow-thread.js'
import type { ViewRead } from './workflow-view-worker.js'
import { WorkflowThreadReceiver, type WorkflowThreadSnapshot, type WorkflowWorkerInput } from './workflow-worker-snapshot.js'
import english from './locales/en.json'
import chinese from './locales/zh.json'

registerCatalog('en', english)
registerCatalog('zh', chinese)

interface QueuedTask {
  readonly id: number
  readonly slot: string
  readonly kind: WorkflowTaskKind
  readonly priority: number
  readonly seq: number
  readonly input: WorkflowWorkerInput
  readonly answers: Map<string, unknown>
  readonly facts: NonNullable<Parameters<typeof workflowScenes>[2]>
  waitingForReads: boolean
}

const receiver = new WorkflowThreadReceiver()
const tasks = new Map<number, QueuedTask>()
const slotTaskIds = new Map<string, number>()
const measureAnswers = new Map<string, unknown>()
const widgetMeasureAnswers = new Map<string, unknown>()
let cachedWidgetMeasureKey: string | undefined
const WIDGET_MEASURE_METHODS = new Set(['widgetMeasure', 'representations', 'unavailable'])
const sceneSenders = new Map<string, WorkflowSceneSender>()
const builtBySlot = new Map<string, { readonly id: number; readonly result: ReturnType<typeof workflowScenes> }>()
let keptScenes: WorkflowSceneKeeps['prior'] = new Map()
const scanKeeps = new Map<boolean, ProblemScanKeep>()
let keptLiveRecipe: KeptLiveRecipe | undefined
let nextSeq = 0
let drainScheduled = false

const channel = new MessageChannel()
channel.port1.onmessage = () => {
  drainScheduled = false
  drainNext()
}

function scheduleDrain(): void {
  if (drainScheduled) return
  for (const task of tasks.values()) {
    if (!task.waitingForReads) {
      drainScheduled = true
      channel.port2.postMessage(null)
      return
    }
  }
}

function sceneSenderFor(slot: string): WorkflowSceneSender {
  let sender = sceneSenders.get(slot)
  if (sender === undefined) {
    sender = new WorkflowSceneSender()
    sceneSenders.set(slot, sender)
  }
  return sender
}

function pickNextTask(maxPriority?: number): QueuedTask | undefined {
  let best: QueuedTask | undefined
  for (const task of tasks.values()) {
    if (task.waitingForReads) continue
    if (maxPriority !== undefined && task.priority > maxPriority) continue
    if (best === undefined || task.priority < best.priority || (task.priority === best.priority && task.seq < best.seq)) {
      best = task
    }
  }
  return best
}

function recordAnswers(task: QueuedTask, answers: ReadonlyMap<string, unknown> | undefined): void {
  if (answers === undefined) return
  if (task.kind === 'scenes' && [...answers.keys()].some((key) => key.startsWith('["file",'))) {
    task.facts.clear()
  }
  const scenesInput = task.kind === 'scenes' ? task.input as WorkflowScenesInput : undefined
  for (const [key, answer] of answers) {
    task.answers.set(key, answer)
    if (key.startsWith('["measure",')) {
      if (measureAnswers.size >= 16384) {
        measureAnswers.clear()
        keptScenes = new Map()
      }
      measureAnswers.set(key, answer)
    } else if (
      scenesInput?.widgetMeasureKey !== undefined &&
      (key.startsWith('["widgetMeasure",') || key.startsWith('["representations",') || key.startsWith('["unavailable",'))
    ) {
      if (widgetMeasureAnswers.size >= 4096) {
        widgetMeasureAnswers.clear()
        keptScenes = new Map()
      }
      widgetMeasureAnswers.set(key, answer)
    }
  }
}

function removeTask(id: number): void {
  const task = tasks.get(id)
  if (task === undefined) return
  tasks.delete(id)
  if (slotTaskIds.get(task.slot) === id) slotTaskIds.delete(task.slot)
}

function executeTask(task: QueuedTask): void {
  try {
    receiver.activate(task.input)
    if (task.kind === 'scenes') {
      const input = task.input as WorkflowScenesInput
      const missing = new Map<string, ViewRead>()
      const requested = new Map<string, ViewRead>()
      const keeps = input.widgetMeasureKey === undefined || input.widgetMeasureKey !== cachedWidgetMeasureKey
        ? undefined
        : { prior: keptScenes, next: new Map(keptScenes), answered: (key: string) => task.answers.has(key) }
      const result = workflowScenes(input, (query) => {
        if (query.method === 'measure' && measureAnswers.has(query.key)) return measureAnswers.get(query.key)
        if (input.widgetMeasureKey !== undefined && WIDGET_MEASURE_METHODS.has(query.method) && widgetMeasureAnswers.has(query.key)) {
          return widgetMeasureAnswers.get(query.key)
        }
        requested.set(query.key, query)
        if (!task.answers.has(query.key)) missing.set(query.key, query)
        return task.answers.get(query.key)
      }, task.facts, keeps)
      if (missing.size > 0) {
        task.waitingForReads = true
        self.postMessage({ id: task.id, reads: [...missing.values()] })
      } else {
        removeTask(task.id)
        builtBySlot.set(task.slot, { id: task.id, result })
        if (keeps !== undefined) {
          keptScenes = new Map([...keeps.next].filter(([graphId]) => Object.hasOwn(input.document.graphs, graphId)))
        }
        self.postMessage({
          id: task.id,
          result: sceneSenderFor(task.slot).send(result),
          dependencies: [...requested.values()],
        })
      }
      return
    }
    if (task.kind === 'problems') {
      const input = task.input as WorkflowProblemTaskInput
      const missing = new Map<string, ViewRead>()
      const requested = new Map<string, ViewRead>()
      const read = (query: ViewRead): unknown => {
        requested.set(query.key, query)
        if (!task.answers.has(query.key)) missing.set(query.key, query)
        return task.answers.get(query.key)
      }
      setLocale(input.locale)
      const numbersKey = input.numbersOnly === true
      let nextKeep: ProblemScanKeep | undefined
      const scanKeeping = {
        prior: scanKeeps.get(numbersKey),
        out: (keep: ProblemScanKeep) => { nextKeep = keep },
      }
      const result = scanWorkflowProblems(input, {
        lookupAnswers: (lookup, args) => read({
          key: lookupArgsJson(['lookup', lookup, args], true),
          method: 'lookup',
          args: [lookup, args],
        }) as ReturnType<NonNullable<ActionViewHost['lookupAnswers']>>,
        fileFacts: (digest) => read({
          key: JSON.stringify(['file', [digest]]),
          method: 'file',
          args: [digest],
        }) as ReturnType<NonNullable<ActionViewHost['fileFacts']>>,
      }, scanKeeping)
      if (missing.size > 0) {
        task.waitingForReads = true
        self.postMessage({ id: task.id, reads: [...missing.values()] })
      } else {
        if (nextKeep !== undefined) scanKeeps.set(numbersKey, nextKeep)
        removeTask(task.id)
        self.postMessage({ id: task.id, result, dependencies: [...requested.values()] })
      }
      return
    }
    if (task.kind === 'liveRecipe') {
      const input = task.input as LiveRecipeInput
      const missing = new Map<string, ViewRead>()
      const requested = new Map<string, ViewRead>()
      const recipe = liveRecipe(input, keptLiveRecipe, (query) => {
        requested.set(query.key, query)
        if (!task.answers.has(query.key)) missing.set(query.key, query)
        return task.answers.get(query.key)
      })
      if (missing.size > 0) {
        task.waitingForReads = true
        self.postMessage({ id: task.id, reads: [...missing.values()] })
      } else {
        keptLiveRecipe = recipe
        removeTask(task.id)
        self.postMessage({ id: task.id, result: recipe.result, dependencies: [...requested.values()] })
      }
      return
    }
    if (task.kind === 'availabilityStands') {
      const input = task.input as AvailabilityStandsInput
      const missing = new Map<string, ViewRead>()
      const requested = new Map<string, ViewRead>()
      const result = input.beforeEdit !== undefined && availabilityStands(input, input.beforeEdit, (query) => {
        requested.set(query.key, query)
        if (!task.answers.has(query.key)) missing.set(query.key, query)
        return task.answers.get(query.key)
      })
      if (missing.size > 0) {
        task.waitingForReads = true
        self.postMessage({ id: task.id, reads: [...missing.values()] })
      } else {
        removeTask(task.id)
        self.postMessage({ id: task.id, result, dependencies: [...requested.values()] })
      }
      return
    }
    removeTask(task.id)
    self.postMessage({ id: task.id, error: `Unsupported workflow task kind: ${task.kind}` })
  } catch (error) {
    if (task.kind === 'scenes') {
      sceneSenders.delete(task.slot)
      keptScenes = new Map()
    } else if (task.kind === 'problems') {
      scanKeeps.clear()
    }
    removeTask(task.id)
    self.postMessage({ id: task.id, error: error instanceof Error ? error.message : String(error) })
  }
}

function drainNext(): void {
  const next = pickNextTask()
  if (next === undefined) return
  executeTask(next)
  scheduleDrain()
}

self.onmessage = ({ data }: MessageEvent<{
  id: number
  slot?: string
  answers?: ReadonlyMap<string, unknown>
  cancel?: boolean
  ask?: number
  question?: { readonly sockets: readonly ReplacementSocket[] }
} & Partial<WorkflowThreadSnapshot<WorkflowWorkerInput>>>) => {
  if (data.ask !== undefined) {
    let answer: unknown
    try {
      const built = builtBySlot.get(data.slot ?? 'scenes:displayed')
      const nodes = built?.id === data.id ? built.result[0]?.scene.nodes : undefined
      answer = nodes && data.question?.sockets.map((socket) => {
        const node = nodes.find((candidate) => candidate.id === socket.node)
        return node && replacementInputType(node, socket.port, socket.replaceBinding)
      })
    } catch {
      answer = undefined
    }
    self.postMessage({ id: data.id, ask: data.ask, answer })
    return
  }
  if (data.cancel) {
    removeTask(data.id)
    return
  }
  try {
    if (data.input !== undefined && data.slot !== undefined && data.kind !== undefined && data.priority !== undefined) {
      const input = receiver.receive(data as WorkflowThreadSnapshot<WorkflowWorkerInput>)
      if (data.kind === 'scenes') {
        const scenesInput = input as WorkflowScenesInput
        if (scenesInput.widgetMeasureKey !== undefined && scenesInput.widgetMeasureKey !== cachedWidgetMeasureKey) {
          keptScenes = new Map()
          widgetMeasureAnswers.clear()
          cachedWidgetMeasureKey = scenesInput.widgetMeasureKey
        }
      }
      const previousId = slotTaskIds.get(data.slot)
      if (previousId !== undefined && previousId !== data.id) {
        const superseded = tasks.get(previousId)
        tasks.delete(previousId)
        if (superseded?.kind === 'problems') {
          self.postMessage({ id: previousId, error: 'Superseded by newer problem scan' })
        }
      }
      const task: QueuedTask = {
        id: data.id,
        slot: data.slot,
        kind: data.kind as WorkflowTaskKind,
        priority: data.priority,
        seq: ++nextSeq,
        input,
        answers: new Map(),
        facts: new Map(),
        waitingForReads: false,
      }
      recordAnswers(task, data.answers)
      tasks.set(data.id, task)
      slotTaskIds.set(data.slot, data.id)
      // Answer the on-screen picture immediately before any queued lower-priority work.
      if (task.priority <= WORKFLOW_PRIORITY_DISPLAYED_SCENE) {
        let immediate: QueuedTask | undefined
        while ((immediate = pickNextTask(WORKFLOW_PRIORITY_DISPLAYED_SCENE)) !== undefined) {
          executeTask(immediate)
        }
      }
      scheduleDrain()
      return
    }
    const existing = tasks.get(data.id)
    if (existing === undefined) return
    recordAnswers(existing, data.answers)
    existing.waitingForReads = false
    if (existing.priority <= WORKFLOW_PRIORITY_DISPLAYED_SCENE) {
      let immediate: QueuedTask | undefined
      while ((immediate = pickNextTask(WORKFLOW_PRIORITY_DISPLAYED_SCENE)) !== undefined) {
        executeTask(immediate)
      }
    }
    scheduleDrain()
  } catch (error) {
    removeTask(data.id)
    self.postMessage({ id: data.id, error: error instanceof Error ? error.message : String(error) })
  }
}

self.postMessage({ ready: true })
