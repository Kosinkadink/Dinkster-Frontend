import { lookupArgsJson } from '@dinkster/client'
import { registerCatalog, setLocale, type ActionViewHost } from '@dinkster/core'
import { workflowCommand } from './workflow-command.js'
import type { WorkflowEvaluationInput } from './workflow-command-worker.js'
import { scanWorkflowProblems, type ProblemScanKeep } from './workflow-problem-scan.js'
import type { ViewRead } from './workflow-view-worker.js'
import { WorkflowWorkerReceiver, type WorkflowWorkerSnapshot } from './workflow-worker-snapshot.js'
import english from './locales/en.json'
import chinese from './locales/zh.json'

registerCatalog('en', english)
registerCatalog('zh', chinese)

const pending = new Map<number, { readonly input: WorkflowEvaluationInput; readonly answers: Map<string, unknown> }>()
const measureAnswers = new Map<string, unknown>()
const snapshots = new WorkflowWorkerReceiver(true)
// What the last complete scan of each workflow remembered, apart for the numbers-only scan.
const scanKeeps = new Map<string, ProblemScanKeep>()
let running = Promise.resolve()
self.onmessage = ({ data }: MessageEvent<{ id: number; answers?: ReadonlyMap<string, unknown> } & Partial<WorkflowWorkerSnapshot<WorkflowEvaluationInput>>>) => {
  running = running.then(async () => {
    try {
      if (data.releaseLineage !== undefined) {
        for (const id of snapshots.release(data.releaseLineage, pending)) self.postMessage({ id, error: 'Workflow closed' })
        for (const key of [...scanKeeps.keys()]) if (key.startsWith(`${data.releaseLineage} `)) scanKeeps.delete(key)
        return
      }
      if (data.input !== undefined) pending.set(data.id, { input: snapshots.receive(data as WorkflowWorkerSnapshot<WorkflowEvaluationInput>), answers: new Map() })
      const task = pending.get(data.id)
      if (task === undefined) return
      snapshots.activate(task.input)
      for (const [key, answer] of data.answers ?? []) {
        task.answers.set(key, answer)
        if (key.startsWith('["measure",') && typeof answer === 'number') {
          if (measureAnswers.size >= 16384) measureAnswers.clear()
          measureAnswers.set(key, answer)
        }
      }
      const missing = new Map<string, ViewRead>()
      const requested = new Map<string, ViewRead>()
      const read = (query: ViewRead): unknown => {
        if (query.method === 'measure' && measureAnswers.has(query.key)) return measureAnswers.get(query.key)
        requested.set(query.key, query)
        if (!task.answers.has(query.key)) missing.set(query.key, query)
        return task.answers.get(query.key)
      }
      setLocale(task.input.locale)
      // An edit's checks scan the workflow as the Problems list does, so each starts from what the other last remembered.
      const scanKey = `${task.input.document.lineage} ${'invocation' in task.input ? !task.input.checkItems : task.input.numbersOnly === true}`
      let scanKeep: ProblemScanKeep | undefined
      const scanKeeping = { prior: scanKeeps.get(scanKey), out: (keep: ProblemScanKeep) => { scanKeep = keep } }
      const result = 'invocation' in task.input ? await workflowCommand(task.input, read, scanKeeping, () => missing.size > 0) : scanWorkflowProblems(task.input, {
        lookupAnswers: (lookup, args) => read({ key: lookupArgsJson(['lookup', lookup, args], true), method: 'lookup', args: [lookup, args] }) as ReturnType<NonNullable<ActionViewHost['lookupAnswers']>>,
        fileFacts: (digest) => read({ key: JSON.stringify(['file', [digest]]), method: 'file', args: [digest] }) as ReturnType<NonNullable<ActionViewHost['fileFacts']>>,
      }, scanKeeping)
      if (missing.size > 0) self.postMessage({ id: data.id, reads: [...missing.values()] })
      else {
        if (scanKeep !== undefined) {
          scanKeeps.delete(scanKey)
          scanKeeps.set(scanKey, scanKeep)
          // Two per workflow the receiver can hold; the one unused longest goes first.
          if (scanKeeps.size > 32) scanKeeps.delete(scanKeeps.keys().next().value!)
        }
        pending.delete(data.id)
        self.postMessage({ id: data.id, result, dependencies: [...requested.values()] })
      }
    } catch (error) {
      scanKeeps.clear()
      pending.delete(data.id)
      self.postMessage({ id: data.id, error: error instanceof Error ? error.message : String(error) })
    }
  })
}
