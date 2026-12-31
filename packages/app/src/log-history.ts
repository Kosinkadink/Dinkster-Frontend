import { createEffect, createMemo, type Accessor } from 'solid-js'
import { asPromptId, DinksterNormalizer, type ConnectionId } from '@dinkster/core'
import { emptyExecution, ExecutionStore, type DinksterConnection, type ExecutionState, type HistoryRunRecord } from '@dinkster/client'
import { createPageLoad } from '@dinkster/ui'
import { dataRead } from './data-invalidation.js'
import { MAX_PERSISTED_EXECUTION_RESULTS } from './execution-result-persistence.js'
import { appDiagnostic } from './locale.js'
import { useSignal } from './solid-adapter.js'

export interface LogHistorySource {
  readonly connection: DinksterConnection
  readonly id: ConnectionId
  readonly clientId: string
  readonly lineage: string
}

export function storedRunSummary(id: ConnectionId, run: HistoryRunRecord): ExecutionState {
  return {
    ...emptyExecution({ connection: id, prompt: asPromptId(run.jobId) }, run.submittedAt * 1000),
    key: JSON.stringify([id, run.clientId, run.jobId, run.jobRef]),
    status: run.state === 'failed' ? 'error' : run.state,
    errors: run.error?.message ? [appDiagnostic('error', 'runtime', 'history.failed', 'runs.outputs.failed', {},
      { data: { detail: run.error.message } })] : [],
    jobRef: run.jobRef,
    ...(run.sourceDocument === undefined ? {} : { sourceDocument: run.sourceDocument }),
    ...(run.workflowName === undefined ? {} : { workflowName: run.workflowName }),
    ...(run.startedAt === undefined ? {} : { startedAt: run.startedAt * 1000 }),
    endedAt: run.finishedAt * 1000,
  }
}

async function workflowRuns({ connection, id, clientId, lineage }: LogHistorySource) {
  const generation = connection.historyGeneration.get()
  const scope = await connection.historyScope()
  const { records } = await connection.listHistory({ scope, clientId, limit: MAX_PERSISTED_EXECUTION_RESULTS })
  const matches = new Map<string, boolean>()
  const runs: ExecutionState[] = []
  for (const run of records) {
    const digest = run.sourceDocument
    if (run.clientId !== clientId || run.scope !== scope || !digest) continue
    // Revisions share a lineage, while unrelated workflows can have the same title.
    if (!matches.has(digest)) {
      const text = await connection.fetchAssetText(digest)
      try {
        matches.set(digest, text !== undefined && JSON.parse(text)?.lineage === lineage)
      } catch {
        matches.set(digest, false)
      }
    }
    if (matches.get(digest)) runs.push(storedRunSummary(id, run))
  }
  if (generation !== connection.historyGeneration.get())
    throw new DOMException('History context changed', 'AbortError')
  return runs
}

/** Keep history out of the live execution store, including its progress and canvas overlays. */
export function createLogHistory(source: Accessor<LogHistorySource | undefined>, live: Accessor<readonly ExecutionState[]>) {
  const identity = createMemo(source, undefined, {
    equals: (a, b) => a?.connection === b?.connection && a?.lineage === b?.lineage && a?.clientId === b?.clientId,
  })
  const owner = createMemo(() => {
    const scope = identity()
    if (!scope) return
    const generation = useSignal(scope.connection.historyGeneration)
    return { scope, generation }
  })
  const history = createMemo(() => {
    const current = owner()
    if (!current) return
    const { scope } = current
    const key = [scope.clientId, scope.lineage, current.generation()]
    const page = createPageLoad<ExecutionState[]>()
    createEffect(() => void page.load(dataRead(scope.connection, 'run-log', key, () => workflowRuns(scope),
      { cacheable: () => false }), { retainValue: false }))
    return { page, scope, key }
  })
  const executions = createMemo(() => {
    const current = live()
    const stored = history()?.page.value() ?? []
    return [...current, ...stored.filter(run => !current.some(entry => entry.ref.connection === run.ref.connection && entry.jobRef === run.jobRef))]
  })
  const journalFor = (selected: Accessor<ExecutionState | undefined>) => createMemo(() => {
    const result = history()
    const run = selected()
    const jobRef = run?.jobRef
    if (!result || !run || !jobRef || run.logs.length || run.endedAt === undefined ||
      !result.page.value()?.some(entry => entry.jobRef === jobRef && entry.ref.connection === run.ref.connection)) return
    const { connection, id } = result.scope
    const page = createPageLoad<ExecutionState | undefined>()
    createEffect(() => void page.load(dataRead(connection, 'run-log', [...result.key, jobRef], async () => {
      const store = new ExecutionStore()
      const normalizer = new DinksterNormalizer(id, () => run.queuedAt)
      const generation = connection.historyGeneration.get()
      const scope = await connection.historyScope()
      await connection.readRunLog(jobRef, scope, wire => {
        if (wire['jobId'] !== run.ref.prompt || (wire['clientId'] !== undefined && wire['clientId'] !== result.scope.clientId) ||
          (wire['jobRef'] !== undefined && wire['jobRef'] !== jobRef)) return
        for (const event of normalizer.normalize(wire)) if (event.kind === 'log') store.apply(event)
      })
      if (generation !== connection.historyGeneration.get()) return
      return store.get(run.ref)
    }, { cacheable: () => false }), { retainValue: false }))
    return page
  })
  return { executions, journalFor, page: () => history()?.page }
}
