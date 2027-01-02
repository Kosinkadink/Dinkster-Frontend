import { replacementInputType, type ReplacementSocket } from '@dinkster/canvas'
import { lookupArgsJson } from '@dinkster/client'
import { setLocale, type ActionViewHost } from '@dinkster/core'
import { adjustmentNoticeStatus, type AdjustmentNoticeInput } from './adjustment-replay.js'
import { displayCompanionSources, type DisplayCompanionInput } from './display-companion-sources.js'
import { executionRows, type ExecutionSettingsInput } from './execution-settings.js'
import { problemFields, type ProblemFieldsInput } from './problem-fields.js'
import {
  availabilityStands,
  fullScopeClosure,
  liveRecipe,
  queueCompile,
  selectionExecutionScopes,
  type QueueCompileInput,
  type AvailabilityStandsInput,
  type ComparisonCompileInput,
  type KeptLiveRecipe,
  type LiveRecipeInput,
  type SelectionScopesInput,
} from './selection-execution-scopes.js'
import { workflowDependencies, type WorkflowDependenciesInput } from './workflow-asset-locations.js'
import { scanWorkflowProblems, type ProblemScanKeep } from './workflow-problem-scan.js'
import { workflowReplacements, type WorkflowReplacementsInput } from './workflow-replacements.js'
import { workflowScenes, type WorkflowSceneKeeps, type WorkflowScenesInput } from './workflow-scenes.js'
import { WorkflowSceneSender } from './workflow-scene-transfer.js'
import {
  WORKFLOW_PRIORITY_DISPLAYED_SCENE,
  type WorkflowProblemTaskInput,
  type WorkflowTaskKind,
} from './workflow-thread.js'
import type { ViewRead } from './workflow-view-worker.js'
import {
  WorkflowThreadReceiver,
  type WorkflowThreadSnapshot,
  type WorkflowWorkerInput,
} from './workflow-worker-snapshot.js'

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

const WIDGET_MEASURE_METHODS = new Set(['widgetMeasure', 'representations', 'unavailable'])

export type WorkflowThreadInboundMessage = {
  readonly id: number
  readonly slot?: string
  readonly answers?: ReadonlyMap<string, unknown>
  readonly cancel?: boolean
  readonly releaseSlot?: string
  readonly ask?: number
  readonly question?: { readonly sockets: readonly ReplacementSocket[] }
} & Partial<WorkflowThreadSnapshot<WorkflowWorkerInput>>

/**
 * Single-workflow worker execution engine.
 * Holds one workflow's document, declarations, ElaborationMemory, and kept state,
 * answering on-screen pictures ahead of off-screen pictures, problem scans, compiles, and readers.
 */
export class WorkflowThreadServer {
  private readonly receiver = new WorkflowThreadReceiver()
  private readonly tasks = new Map<number, QueuedTask>()
  private readonly slotTaskIds = new Map<string, number>()
  private readonly measureAnswers = new Map<string, unknown>()
  private readonly widgetMeasureAnswers = new Map<string, unknown>()
  private cachedWidgetMeasureKey: string | undefined
  private readonly sceneSenders = new Map<string, WorkflowSceneSender>()
  private readonly builtBySlot = new Map<
    string,
    { readonly id: number; readonly result: ReturnType<typeof workflowScenes> }
  >()
  private readonly keptScenesBySlot = new Map<string, WorkflowSceneKeeps['prior']>()
  private readonly scanKeeps = new Map<boolean, ProblemScanKeep>()
  private keptLiveRecipe: KeptLiveRecipe | undefined
  private nextSeq = 0
  private drainScheduled = false
  private readonly channel = new MessageChannel()

  constructor(private readonly post: (message: unknown) => void) {
    this.channel.port1.onmessage = () => {
      this.drainScheduled = false
      this.drainNext()
    }
  }

  dispose(): void {
    this.tasks.clear()
    this.slotTaskIds.clear()
    this.channel.port1.close()
    this.channel.port2.close()
  }

  private scheduleDrain(): void {
    if (this.drainScheduled) return
    for (const task of this.tasks.values()) {
      if (!task.waitingForReads) {
        this.drainScheduled = true
        this.channel.port2.postMessage(null)
        return
      }
    }
  }

  private sceneSenderFor(slot: string): WorkflowSceneSender {
    let sender = this.sceneSenders.get(slot)
    if (sender === undefined) {
      sender = new WorkflowSceneSender()
      this.sceneSenders.set(slot, sender)
    }
    return sender
  }

  private pickNextTask(maxPriority?: number): QueuedTask | undefined {
    let best: QueuedTask | undefined
    for (const task of this.tasks.values()) {
      if (task.waitingForReads) {
        // A background compile cannot yield when the displayed scene's answers
        // arrive. Keep the worker free for that retry or another visible pane.
        if (maxPriority === undefined && task.priority <= WORKFLOW_PRIORITY_DISPLAYED_SCENE) return undefined
        continue
      }
      if (maxPriority !== undefined && task.priority > maxPriority) continue
      if (
        best === undefined ||
        task.priority < best.priority ||
        (task.priority === best.priority && task.seq < best.seq)
      ) {
        best = task
      }
    }
    return best
  }

  private recordAnswers(task: QueuedTask, answers: ReadonlyMap<string, unknown> | undefined): void {
    if (answers === undefined) return
    if (task.kind === 'scenes' && [...answers.keys()].some((key) => key.startsWith('["file",'))) {
      task.facts.clear()
    }
    const scenesInput = task.kind === 'scenes' ? (task.input as WorkflowScenesInput) : undefined
    for (const [key, answer] of answers) {
      task.answers.set(key, answer)
      if (key.startsWith('["measure",')) {
        if (this.measureAnswers.size >= 16384) {
          this.measureAnswers.clear()
          this.keptScenesBySlot.clear()
        }
        this.measureAnswers.set(key, answer)
      } else if (
        scenesInput?.widgetMeasureKey !== undefined &&
        (key.startsWith('["widgetMeasure",') ||
          key.startsWith('["representations",') ||
          key.startsWith('["unavailable",'))
      ) {
        if (this.widgetMeasureAnswers.size >= 4096) {
          this.widgetMeasureAnswers.clear()
          this.keptScenesBySlot.clear()
        }
        this.widgetMeasureAnswers.set(key, answer)
      }
    }
  }

  private removeTask(id: number): void {
    const task = this.tasks.get(id)
    if (task === undefined) return
    this.tasks.delete(id)
    if (this.slotTaskIds.get(task.slot) === id) this.slotTaskIds.delete(task.slot)
    if (task.waitingForReads && task.priority <= WORKFLOW_PRIORITY_DISPLAYED_SCENE) this.scheduleDrain()
  }

  private executeWithReads<Result>(
    task: QueuedTask,
    run: (read: (query: ViewRead) => unknown) => Result,
  ): void {
    const missing = new Map<string, ViewRead>()
    const requested = new Map<string, ViewRead>()
    const result = run((query) => {
      requested.set(query.key, query)
      if (!task.answers.has(query.key)) missing.set(query.key, query)
      return task.answers.get(query.key)
    })
    if (missing.size > 0) {
      task.waitingForReads = true
      this.post({ id: task.id, reads: [...missing.values()] })
    } else {
      this.removeTask(task.id)
      this.post({ id: task.id, result, dependencies: [...requested.values()] })
    }
  }

  private executeTask(task: QueuedTask): void {
    try {
      this.receiver.activate(task.input)
      switch (task.kind) {
        case 'scenes': {
          const input = task.input as WorkflowScenesInput
          const missing = new Map<string, ViewRead>()
          const requested = new Map<string, ViewRead>()
          const slotPrior = this.keptScenesBySlot.get(task.slot) ?? new Map()
          const keeps =
            input.widgetMeasureKey === undefined || input.widgetMeasureKey !== this.cachedWidgetMeasureKey
              ? undefined
              : {
                  prior: slotPrior,
                  next: new Map(slotPrior),
                  answered: (key: string) => task.answers.has(key),
                }
          const result = workflowScenes(
            input,
            (query) => {
              if (query.method === 'measure' && this.measureAnswers.has(query.key))
                return this.measureAnswers.get(query.key)
              if (
                input.widgetMeasureKey !== undefined &&
                WIDGET_MEASURE_METHODS.has(query.method) &&
                this.widgetMeasureAnswers.has(query.key)
              ) {
                return this.widgetMeasureAnswers.get(query.key)
              }
              requested.set(query.key, query)
              if (!task.answers.has(query.key)) missing.set(query.key, query)
              return task.answers.get(query.key)
            },
            task.facts,
            keeps,
          )
          if (missing.size > 0) {
            task.waitingForReads = true
            this.post({ id: task.id, reads: [...missing.values()] })
          } else {
            this.removeTask(task.id)
            this.builtBySlot.set(task.slot, { id: task.id, result })
            if (keeps !== undefined) {
              this.keptScenesBySlot.set(
                task.slot,
                new Map([...keeps.next].filter(([graphId]) => Object.hasOwn(input.document.graphs, graphId))),
              )
            }
            this.post({
              id: task.id,
              result: this.sceneSenderFor(task.slot).send(result),
              dependencies: [...requested.values()],
            })
          }
          return
        }
        case 'problems': {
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
            prior: this.scanKeeps.get(numbersKey),
            out: (keep: ProblemScanKeep) => {
              nextKeep = keep
            },
          }
          const result = scanWorkflowProblems(
            input,
            {
              lookupAnswers: (lookup, args) =>
                read({
                  key: lookupArgsJson(['lookup', lookup, args], true),
                  method: 'lookup',
                  args: [lookup, args],
                }) as ReturnType<NonNullable<ActionViewHost['lookupAnswers']>>,
              fileFacts: (digest) =>
                read({
                  key: JSON.stringify(['file', [digest]]),
                  method: 'file',
                  args: [digest],
                }) as ReturnType<NonNullable<ActionViewHost['fileFacts']>>,
            },
            scanKeeping,
          )
          if (missing.size > 0) {
            task.waitingForReads = true
            this.post({ id: task.id, reads: [...missing.values()] })
          } else {
            if (nextKeep !== undefined) this.scanKeeps.set(numbersKey, nextKeep)
            this.removeTask(task.id)
            this.post({
              id: task.id,
              result,
              dependencies: [...requested.values()],
            })
          }
          return
        }
        case 'liveRecipe': {
          const input = task.input as LiveRecipeInput
          const missing = new Map<string, ViewRead>()
          const requested = new Map<string, ViewRead>()
          const recipe = liveRecipe(input, this.keptLiveRecipe, (query) => {
            requested.set(query.key, query)
            if (!task.answers.has(query.key)) missing.set(query.key, query)
            return task.answers.get(query.key)
          })
          if (missing.size > 0) {
            task.waitingForReads = true
            this.post({ id: task.id, reads: [...missing.values()] })
          } else {
            this.keptLiveRecipe = recipe
            this.removeTask(task.id)
            this.post({
              id: task.id,
              result: recipe.result,
              dependencies: [...requested.values()],
            })
          }
          return
        }
        case 'availabilityStands': {
          const input = task.input as AvailabilityStandsInput
          this.executeWithReads(
            task,
            (read) => input.beforeEdit !== undefined && availabilityStands(input, input.beforeEdit, read),
          )
          return
        }
        case 'scopeClosure': {
          const input = task.input as ComparisonCompileInput
          this.executeWithReads(task, (read) => fullScopeClosure(input, read))
          return
        }
        case 'queueCompile': {
          this.executeWithReads(task, (read) => queueCompile(task.input as QueueCompileInput, read))
          return
        }
        case 'selectionScopes': {
          const input = task.input as SelectionScopesInput
          this.executeWithReads(task, (read) => {
            const scopes = selectionExecutionScopes(input, read)
            const { analysis, ...result } = scopes ?? {
              analysis: undefined,
            }
            return { ...result, last: analysis?.last }
          })
          return
        }
        case 'displayCompanion': {
          const input = task.input as DisplayCompanionInput
          this.executeWithReads(task, (read) => displayCompanionSources(input, read))
          return
        }
        case 'adjustmentNotice': {
          const result = adjustmentNoticeStatus(task.input as AdjustmentNoticeInput)
          this.removeTask(task.id)
          this.post({ id: task.id, result })
          return
        }
        case 'problemFields': {
          const result = problemFields(task.input as ProblemFieldsInput)
          this.removeTask(task.id)
          this.post({ id: task.id, result })
          return
        }
        case 'executionSettings': {
          const result = executionRows(task.input as ExecutionSettingsInput)
          this.removeTask(task.id)
          this.post({ id: task.id, result })
          return
        }
        case 'dependencies': {
          const result = workflowDependencies(task.input as WorkflowDependenciesInput)
          this.removeTask(task.id)
          this.post({ id: task.id, result })
          return
        }
        case 'replacements': {
          const result = workflowReplacements(task.input as WorkflowReplacementsInput)
          this.removeTask(task.id)
          this.post({ id: task.id, result })
          return
        }
      }
    } catch (error) {
      if (task.kind === 'scenes') {
        this.sceneSenders.delete(task.slot)
        this.keptScenesBySlot.delete(task.slot)
      } else if (task.kind === 'problems') {
        this.scanKeeps.clear()
      } else if (task.kind === 'liveRecipe') {
        this.keptLiveRecipe = undefined
      }
      this.removeTask(task.id)
      this.post({
        id: task.id,
        error: error instanceof Error ? error.message : String(error),
      })
    }
  }

  private drainNext(): void {
    const next = this.pickNextTask()
    if (next === undefined) return
    this.executeTask(next)
    this.scheduleDrain()
  }

  handleMessage(data: WorkflowThreadInboundMessage): void {
    if (data.releaseSlot !== undefined) {
      const slot = data.releaseSlot
      const taskId = this.slotTaskIds.get(slot)
      if (taskId !== undefined) this.removeTask(taskId)
      this.receiver.releaseSlot(slot)
      this.builtBySlot.delete(slot)
      this.sceneSenders.delete(slot)
      this.keptScenesBySlot.delete(slot)
      this.post({ id: data.id, releasedSlot: slot })
      return
    }
    if (data.ask !== undefined) {
      let answer: unknown
      try {
        const built = this.builtBySlot.get(data.slot ?? 'scenes:displayed')
        const nodes = built?.id === data.id ? built.result[0]?.scene.nodes : undefined
        answer =
          nodes &&
          data.question?.sockets.map((socket) => {
            const node = nodes.find((candidate) => candidate.id === socket.node)
            return node && replacementInputType(node, socket.port, socket.replaceBinding)
          })
      } catch {
        answer = undefined
      }
      this.post({ id: data.id, ask: data.ask, answer })
      return
    }
    if (data.cancel) {
      const existed = this.tasks.has(data.id)
      this.removeTask(data.id)
      if (existed) this.post({ id: data.id, cancelled: true })
      return
    }
    try {
      if (
        data.input !== undefined &&
        data.slot !== undefined &&
        data.kind !== undefined &&
        data.priority !== undefined
      ) {
        const input = this.receiver.receive(data as WorkflowThreadSnapshot<WorkflowWorkerInput>)
        if (data.kind === 'scenes') {
          const scenesInput = input as WorkflowScenesInput
          if (
            scenesInput.widgetMeasureKey !== undefined &&
            scenesInput.widgetMeasureKey !== this.cachedWidgetMeasureKey
          ) {
            this.keptScenesBySlot.clear()
            this.widgetMeasureAnswers.clear()
            this.cachedWidgetMeasureKey = scenesInput.widgetMeasureKey
          }
        }
        const previousId = this.slotTaskIds.get(data.slot)
        if (previousId !== undefined && previousId !== data.id) {
          const superseded = this.tasks.get(previousId)
          this.tasks.delete(previousId)
          if (superseded?.kind === 'problems') {
            this.post({
              id: previousId,
              error: 'Superseded by newer problem scan',
            })
          } else if (superseded !== undefined) {
            this.post({ id: previousId, cancelled: true })
          }
        }
        const task: QueuedTask = {
          id: data.id,
          slot: data.slot,
          kind: data.kind as WorkflowTaskKind,
          priority: data.priority,
          seq: ++this.nextSeq,
          input,
          answers: new Map(),
          facts: new Map(),
          waitingForReads: false,
        }
        this.recordAnswers(task, data.answers)
        this.tasks.set(data.id, task)
        this.slotTaskIds.set(data.slot, data.id)
        // Answer the on-screen picture immediately before any queued lower-priority work.
        if (task.priority <= WORKFLOW_PRIORITY_DISPLAYED_SCENE) {
          let immediate: QueuedTask | undefined
          while ((immediate = this.pickNextTask(WORKFLOW_PRIORITY_DISPLAYED_SCENE)) !== undefined) {
            this.executeTask(immediate)
          }
        }
        this.scheduleDrain()
        return
      }
      const existing = this.tasks.get(data.id)
      if (existing === undefined) return
      this.recordAnswers(existing, data.answers)
      existing.waitingForReads = false
      if (existing.priority <= WORKFLOW_PRIORITY_DISPLAYED_SCENE) {
        let immediate: QueuedTask | undefined
        while ((immediate = this.pickNextTask(WORKFLOW_PRIORITY_DISPLAYED_SCENE)) !== undefined) {
          this.executeTask(immediate)
        }
      }
      this.scheduleDrain()
    } catch (error) {
      if (data.kind === 'scenes' && data.slot !== undefined) {
        this.sceneSenders.delete(data.slot)
        this.keptScenesBySlot.delete(data.slot)
      }
      this.removeTask(data.id)
      this.post({
        id: data.id,
        error: error instanceof Error ? error.message : String(error),
      })
    }
  }
}
