import type { ExecutionState } from '@dinkster/client'
import { isDinksterRegionEntry, type DinksterGraphWire } from '@dinkster/core'
import { t } from '@dinkster/core'
import Snowflake from 'lucide-solid/icons/snowflake'
import { ProductButton } from './ProductControls.js'
import { Icon } from './Icon.js'
import { useAppMessage } from './locale.js'

const STATUS_LABELS: Readonly<Record<ExecutionState['status'], string>> = {
  queued: 'execution.status.queued',
  running: 'execution.status.running',
  completed: 'execution.status.completed',
  error: 'execution.status.error',
  interrupted: 'execution.status.interrupted',
  cancelled: 'execution.cancel.cancelled',
}

export const executionStatusLabel = (status: ExecutionState['status']): string =>
  t(STATUS_LABELS[status])

export interface ExecutionProgress {
  readonly finished: number
  readonly total: number
  readonly value: number
  /** How far the running node is through its own work, when it reports that. */
  readonly node?: number | undefined
}

const terminalNode = (state: ExecutionState['nodes'][string]['state']): boolean =>
  state === 'done' || state === 'cached'

const scheduledGraphNodes = (
  entry: ExecutionState,
  graph: DinksterGraphWire,
  prefix = '',
): ReadonlySet<string> | undefined => {
  const scheduled = new Set<string>()
  for (const [nodeId, node] of Object.entries(graph.nodes)) {
    const runtimeId = `${prefix}${nodeId}`
    if (!isDinksterRegionEntry(node)) {
      scheduled.add(runtimeId)
      continue
    }
    const progress = entry.regions[runtimeId]
    const iterations = progress?.iterations ?? progress?.finishedIterations
    if (iterations === undefined) return undefined
    for (let iteration = 0; iteration < iterations; iteration += 1) {
      const body = scheduledGraphNodes(entry, node.region.body, `${runtimeId}[${iteration}]/`)
      if (body === undefined) return undefined
      for (const bodyNodeId of body) scheduled.add(bodyNodeId)
    }
  }
  return scheduled
}

export function executionProgress(entry: ExecutionState): ExecutionProgress | undefined {
  if (entry.artifact === undefined) return undefined
  const scheduled = entry.artifact?.dinksterGraph === undefined
    ? new Set(Object.keys(entry.artifact.prompt))
    : scheduledGraphNodes(entry, entry.artifact.dinksterGraph)
  if (scheduled === undefined) return undefined
  const total = scheduled.size
  if (total === 0) return undefined
  const nodes = [...scheduled].map((nodeId) => entry.nodes[nodeId]).filter((node) => node !== undefined)
  const finished = nodes.filter((node) => terminalNode(node.state)).length
  const reported = nodes
    .filter((node) => node.state === 'running' && node.value !== undefined && Number.isFinite(node.value))
    .map((node) => Math.min(1, Math.max(0, node.value!)))
  const active = reported.reduce((sum, value) => sum + value, 0)
  return { finished, total, value: Math.min(1, (finished + active) / total), node: reported[0] }
}

export function ExecutionOpenButton(props: {
  readonly entry: ExecutionState
  readonly title: string
  readonly onOpen?: (() => void) | undefined
}) {
  const message = useAppMessage()
  const label = () => props.entry.artifact
    ? message('execution.openNamed', { title: props.title, prompt: props.entry.ref.prompt, status: executionStatusLabel(props.entry.status).toLocaleLowerCase() })
    : message('execution.snapshotUnavailable')
  return <ProductButton type="button" variant="ghost" size="compact" class="execution-open"
    aria-label={label()}
    data-tooltip-label={props.entry.artifact ? message('execution.openFrozenView') : label()}
    disabled={!props.entry.artifact} onClick={props.onOpen}><Icon icon={Snowflake} /></ProductButton>
}
