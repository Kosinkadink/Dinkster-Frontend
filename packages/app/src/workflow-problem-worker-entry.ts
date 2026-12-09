import { lookupArgsJson } from '@dinkster/client'
import type { ActionViewHost } from '@dinkster/core'
import { scanWorkflowProblems, type WorkflowProblemInput } from './workflow-problem-scan.js'
import type { ProblemRead, ProblemWorkerReply, ProblemWorkerRequest } from './workflow-problem-worker.js'
import { WorkflowWorkerReceiver } from './workflow-worker-snapshot.js'

const worker = self as unknown as {
  onmessage: ((event: MessageEvent<ProblemWorkerRequest>) => void) | null
  postMessage(value: ProblemWorkerReply): void
}
const pending = new Map<number, { readonly input: WorkflowProblemInput; readonly answers: Map<string, unknown> }>()
const snapshots = new WorkflowWorkerReceiver()

worker.onmessage = ({ data }) => {
  try {
    if ('releaseLineage' in data && data.releaseLineage !== undefined) {
      for (const id of snapshots.release(data.releaseLineage, pending)) worker.postMessage({ id, error: 'Workflow closed' })
      return
    }
    if ('input' in data) pending.set(data.id, { input: snapshots.receive(data), answers: new Map() })
    const task = pending.get(data.id)
    if (task === undefined) return
    snapshots.activate(task.input.document)
    if ('answers' in data) for (const [key, answer] of data.answers) task.answers.set(key, answer)
    const missing = new Map<string, ProblemRead>()
    const read = (query: ProblemRead): unknown => {
      if (!task.answers.has(query.key)) missing.set(query.key, query)
      return task.answers.get(query.key)
    }
    const reads: Required<Pick<ActionViewHost, 'lookupAnswers' | 'fileFacts'>> = {
      lookupAnswers: (lookup, args) => read({ kind: 'lookup', key: lookupArgsJson(['lookup', lookup, args], true), lookup, args }) as ReturnType<NonNullable<ActionViewHost['lookupAnswers']>>,
      fileFacts: (digest) => read({ kind: 'file', key: JSON.stringify(['file', digest]), digest }) as ReturnType<NonNullable<ActionViewHost['fileFacts']>>,
    }
    const result = scanWorkflowProblems(task.input, reads)
    if (missing.size > 0) worker.postMessage({ id: data.id, reads: [...missing.values()] })
    else {
      pending.delete(data.id)
      worker.postMessage({ id: data.id, result })
    }
  } catch (error) {
    pending.delete(data.id)
    worker.postMessage({ id: data.id, error: error instanceof Error ? error.message : String(error) })
  }
}
