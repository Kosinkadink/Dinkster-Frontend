import { t } from '@dinkster/core'
import type { ExecutionLogEntry, ExecutionState } from '@dinkster/client'

/** The journal retains operation boundaries even when intermediate steps are gone. */
export function executionMessages(execution: ExecutionState) {
  const progress = new Map(Object.entries(execution.progressReports ?? {}))
  const live = new Map<string, ExecutionLogEntry>()
  // A runtime node has one step counter. Only its most recent sampling
  // interval can own it; keep every other operation's own message intact.
  for (const entry of execution.logs) {
    const id = entry.runtimeNodeId
    if (!id || entry.operation?.kind !== 'sampling') continue
    const report = progress.get(id)
    if (!report) continue
    if (entry.operation.state === 'running') {
      if (report.seq === undefined || report.seq > entry.seq) live.set(id, entry)
    } else if (report.seq === undefined || report.seq < (entry.updatedSeq ?? entry.seq)) {
      progress.delete(id)
      live.delete(id)
    }
  }
  const logs = execution.logs.map((entry) => {
    const { operation, runtimeNodeId: id } = entry
    if (!operation || !id) return entry
    const report = progress.get(id)
    const running = operation.state === 'running'
    const node = execution.nodes[id]?.state
    const ended = execution.endedAt !== undefined || (node !== undefined && node !== 'running' && node !== 'pending')
    if (live.get(id) === entry && report?.step !== undefined && report.total !== undefined) {
      const count = t('executionLog.progress.phaseCount', { step: report.step, total: report.total })
      if (!ended) return { ...entry, message: report.text ? `${report.text}, ${count}` : count }
      live.delete(id)
      progress.delete(id)
      return { ...entry, updatedAt: report.endedAt ?? execution.endedAt ?? report.updatedAt,
        message: t('executionLog.progress.stopped', { count }) }
    }
    return running && ended ? {
      ...entry, updatedAt: execution.endedAt ?? report?.endedAt ?? entry.timestamp,
      message: t('executionLog.progress.interrupted', { operation: entry.message }),
    } : entry
  })
  return { logs, progress, live }
}
