import type { ExecutionState, ValuePeekResult } from '@dinkster/client'
import {
  occurrenceKey,
  parseDinksterRuntimePath,
  parseOccurrenceKey,
  type Occurrence,
  type RegionProgress,
} from '@dinkster/core'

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

export function executionAtIterations(
  execution: ExecutionState,
  selected: Readonly<Record<string, number>>,
): ExecutionState {
  if (execution.status === 'queued' || execution.status === 'running') return execution
  const matches = (id: string) => runtimeMatchesIterations(id, execution.regions, selected)
  const filter = <T,>(entries: Readonly<Record<string, T>>): Record<string, T> =>
    Object.fromEntries(Object.entries(entries).filter(([id]) => matches(id)))
  return {
    ...execution,
    nodes: filter(execution.nodes),
    outputs: filter(execution.outputs),
    previews: filter(execution.previews),
    regions: filter(execution.regions),
    errors: execution.errors.filter((error) => typeof error.data?.['runtimeId'] !== 'string' || matches(error.data['runtimeId'])),
    artifacts: execution.artifacts.filter((artifact) => matches(artifact.nodeId)),
  }
}

export interface RegionIterationNode {
  readonly runtimeId: string
  readonly occurrence: Occurrence
  readonly outputIds: readonly string[]
  readonly state: ExecutionState['nodes'][string]['state'] | 'cancelled'
  readonly progress?: number
  readonly iterationPath: readonly { readonly nodeId: string; readonly iteration: number }[]
}

export interface RegionIteration {
  readonly key: string
  readonly path: RegionIterationNode['iterationPath']
  readonly nodes: readonly RegionIterationNode[]
}

export interface RegionIterationInventory {
  readonly runtimeId: string
  readonly expectedIterations: number | null
  readonly finishedIterations?: number
  readonly iterations: readonly RegionIteration[]
}

export interface RegionValuePresentation {
  readonly available: boolean
  readonly typeId: string
  readonly value?: string
  readonly reason: string
}

export function regionValuePresentation(result: ValuePeekResult): RegionValuePresentation {
  if (!result.available) {
    return { available: false, typeId: '', reason: result.reason }
  }
  return {
    available: true,
    typeId: result.descriptor.typeId,
    ...(result.descriptor.value === undefined ? {} : { value: String(result.descriptor.value) }),
    reason: '',
  }
}

const flattenedRuntimeId = (runtimeId: string): string | undefined =>
  parseDinksterRuntimePath(runtimeId)?.map((segment) => segment.nodeId).join('.')

export function regionIterationInventory(
  execution: ExecutionState,
  regionOccurrence: Occurrence,
): RegionIterationInventory | undefined {
  const artifact = execution.artifact
  if (artifact === undefined) return undefined
  const runtimeId = artifact.provenance.fromSource[occurrenceKey(regionOccurrence)]
    ?.find((candidate) => execution.regions[candidate] !== undefined)
  if (runtimeId === undefined) return undefined
  const region = execution.regions[runtimeId]!
  const grouped = new Map<string, { path: RegionIterationNode['iterationPath']; nodes: RegionIterationNode[] }>()
  for (const [bodyRuntimeId, progress] of Object.entries(execution.nodes)) {
    const path = parseDinksterRuntimePath(bodyRuntimeId)
    const root = path?.[0]
    if (path === undefined || path.length < 2 || root?.nodeId !== runtimeId || root.iteration === undefined) continue
    const flatId = flattenedRuntimeId(bodyRuntimeId)
    if (flatId === undefined) continue
    const sourceKey = artifact.provenance.toSource[flatId]
    if (sourceKey === undefined) continue
    let occurrence: Occurrence
    try {
      occurrence = parseOccurrenceKey(sourceKey)
    } catch {
      continue
    }
    const iterationPath = path.flatMap((segment) =>
      segment.iteration === undefined ? [] : [{ nodeId: segment.nodeId, iteration: segment.iteration }])
    const key = JSON.stringify(iterationPath)
    let entry = grouped.get(key)
    if (entry === undefined) {
      entry = { path: iterationPath, nodes: [] }
      grouped.set(key, entry)
    }
    const outputIds = new Set([
      ...(artifact.prompt[flatId]?.outputIds ?? []),
      ...Object.keys(progress.outputs ?? {}),
    ])
    const cancelled = region.iterationStates?.[root.iteration] === 'cancelled'
      && (progress.state === 'skipped' || progress.state === 'running')
    entry.nodes.push({
      runtimeId: bodyRuntimeId,
      occurrence,
      outputIds: [...outputIds],
      state: cancelled ? 'cancelled' : progress.state,
      ...(progress.value === undefined || cancelled ? {} : { progress: Math.max(0, Math.min(1, progress.value)) }),
      iterationPath,
    })
  }
  const iterations = [...grouped.entries()]
    .map(([key, entry]) => ({ key, path: entry.path, nodes: entry.nodes.sort((a, b) => a.runtimeId.localeCompare(b.runtimeId)) }))
    .sort((a, b) => {
      const count = Math.max(a.path.length, b.path.length)
      for (let index = 0; index < count; index++) {
        const left = a.path[index]
        const right = b.path[index]
        if (left === undefined || right === undefined) return left === undefined ? -1 : 1
        if (left.iteration !== right.iteration) return left.iteration - right.iteration
        const node = left.nodeId.localeCompare(right.nodeId)
        if (node !== 0) return node
      }
      return 0
    })
  return {
    runtimeId,
    expectedIterations: region.iterations,
    ...(region.finishedIterations === undefined ? {} : { finishedIterations: region.finishedIterations }),
    iterations,
  }
}
