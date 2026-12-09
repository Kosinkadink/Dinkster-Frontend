import type { ExecutionState } from '@dinkster/client'
import { occurrencesForView, t, type RegionProgress } from '@dinkster/core'

export function selectedRegionIteration(region: RegionProgress, selected?: number): number | undefined {
  const states = Object.entries(region.iterationStates ?? {})
  const observed = states.map(([index]) => Number(index))
  const count = region.iterations ?? (observed.length === 0 ? region.finishedIterations ?? 0 : Math.max(...observed) + 1)
  if (count === 0) return undefined
  if (selected !== undefined) return Math.max(0, Math.min(count - 1, selected))
  const failed = states.find(([, state]) => state === 'failed')
  if (failed !== undefined) return Number(failed[0])
  const completed = states.filter(([, state]) => state === 'completed').map(([index]) => Number(index))
  return completed.length > 0 ? Math.max(...completed) : Math.max(0, (region.finishedIterations ?? 1) - 1, ...observed)
}

/** A nested runtime id is visible only inside its chosen enclosing iterations. */
export function runtimeMatchesIterations(
  runtimeId: string,
  regions: ExecutionState['regions'],
  selected: Readonly<Record<string, number>>,
): boolean {
  const parts = runtimeId.split('/')
  return parts.every((part, index) => {
    const match = /\[(\d+)\]$/.exec(part)
    if (match === null) return true
    const regionId = [...parts.slice(0, index), part.slice(0, match.index)].join('/')
    const region = regions[regionId]
    return region === undefined || Number(match[1]) === selectedRegionIteration(region, selected[regionId])
  })
}

export function executionAtIterations(execution: ExecutionState, selected: Readonly<Record<string, number>>): ExecutionState {
  if (execution.status === 'queued' || execution.status === 'running') return execution
  const matches = (id: string) => runtimeMatchesIterations(id, execution.regions, selected)
  const filter = <T,>(entries: Readonly<Record<string, T>>): Record<string, T> =>
    Object.fromEntries(Object.entries(entries).filter(([id]) => matches(id)))
  return {
    ...execution,
    nodes: filter(execution.nodes), outputs: filter(execution.outputs), previews: filter(execution.previews),
    regions: filter(execution.regions),
    errors: execution.errors.filter((error) => typeof error.data?.['runtimeId'] !== 'string' || matches(error.data['runtimeId'])),
    artifacts: execution.artifacts.filter((artifact) => matches(artifact.nodeId)),
  }
}

export function iterationForView(execution: ExecutionState, path: readonly string[], selected: Readonly<Record<string, number>>) {
  for (let depth = path.length - 1; depth >= 0; depth--) {
    const occurrences = occurrencesForView({ instancePath: path.slice(0, depth), runtimeIds: Object.keys(execution.regions),
      toSource: execution.artifact?.provenance.toSource })
    const runtimeId = occurrences.own.get(path[depth]!)?.[0]
    const region = runtimeId === undefined ? undefined : execution.regions[runtimeId]
    const index = region === undefined ? undefined : selectedRegionIteration(region, selected[runtimeId!])
    if (runtimeId !== undefined && region !== undefined && index !== undefined) return { runtimeId, region, index }
  }
  return undefined
}

export function cancelledIterationMessage(region: RegionProgress): string {
  const failed = Object.entries(region.iterationStates ?? {}).find(([, state]) => state === 'failed')
  return failed === undefined ? t('repeatHistory.cancelled') : t('repeatHistory.cancelledByIteration', { index: Number(failed[0]) + 1 })
}

export function stoppedRepeats(execution: ExecutionState) {
  if (execution.status !== 'error' && execution.status !== 'interrupted' && execution.status !== 'cancelled') return []
  return Object.entries(execution.regions).flatMap(([runtimeId, region]) => {
    const stopped = Object.entries(region.iterationStates ?? {}).find(([, state]) => state === 'failed')
      ?? Object.entries(region.iterationStates ?? {}).find(([, state]) => state === 'cancelled')
    const index = stopped === undefined ? undefined : Number(stopped[0])
    if (region.kind !== 'repeat' || index === undefined) return []
    return [{ runtimeId, index, count: region.iterations ?? Math.max(index + 1, region.finishedIterations ?? 0) }]
  })
}
