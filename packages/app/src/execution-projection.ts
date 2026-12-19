/**
 * Project backend runtime state onto one concrete canvas view.
 *
 * The execution store deliberately keeps runtime ids: they are the only
 * identities that stay unique when one graph definition is instantiated
 * twice. Projection belongs at the view boundary, where the navigated
 * instance path is finally known. Compile provenance translates lowered
 * runtime names back to qualified source occurrences; the core mapper's
 * parse fallback preserves the historical node-id behavior for foreign or
 * reconciled executions that have no locally retained artifact.
 */

import { nodeStatesForGraph, sceneNodeTarget, type Scene } from '@dinkster/canvas'
import type { ExecutionLogEntry } from '@dinkster/client'
import {
  occurrencesForView,
  parseDinksterRuntimePath,
  type NodeProgress,
  type RegionProgress,
} from '@dinkster/core'
import { selectedRegionIteration } from './region-iteration.js'

export function projectExecutionNodeStates(args: {
  readonly states: Readonly<Record<string, NodeProgress>>
  readonly logs?: readonly ExecutionLogEntry[]
  readonly scene: Scene
  /** Undefined means navigation provenance is untrustworthy: never guess. */
  readonly instancePath: readonly string[] | undefined
  readonly toSource?: Readonly<Record<string, string>> | undefined
}): Readonly<Record<string, NodeProgress>> {
  if (args.instancePath === undefined) return {}

  // Output publication can outlive the load. Stop its highlight without
  // declaring the node successful or hiding concurrent work in a subgraph.
  const loading = new Map<string, boolean>()
  for (const { runtimeNodeId: id, operation, seq } of args.logs ?? []) {
    if (id === undefined || operation?.kind !== 'loading') continue
    const node = args.states[id]
    if (node?.state !== 'running' || node.startedSeq === undefined || seq <= node.startedSeq) continue
    loading.set(id, loading.get(id) === true || operation.state === 'running')
  }
  const runtimeIds = Object.keys(args.states).filter((id) => loading.get(id) !== false)
  const toSource = { ...args.toSource }
  for (const [runtimeId, progress] of Object.entries(args.states)) {
    if (progress.displayRuntimeNodeId === undefined) continue
    toSource[runtimeId] = args.toSource?.[progress.displayRuntimeNodeId] ?? progress.displayRuntimeNodeId
  }
  const occurrences = occurrencesForView({
    instancePath: args.instancePath,
    runtimeIds,
    toSource,
  })
  const sceneNodes = new Map(args.scene.nodes.map((node) => [node.id, node]))
  return nodeStatesForGraph(args.states, args.scene, (id, isSubgraph) => {
    const node = sceneNodes.get(id)
    const target = node === undefined ? undefined : sceneNodeTarget(args.scene, node)
    // A node opened in place ran in its own occurrence.
    const viewed = node?.source === undefined ? occurrences : occurrencesForView({
      instancePath: target!.instancePath, runtimeIds, toSource,
    })
    const ownId = target?.nodeId ?? id
    return node?.regionKind !== undefined || !isSubgraph
      ? (viewed.own.get(ownId) ?? []) : (viewed.inner.get(ownId) ?? [])
  })
}

function iterationForRegion(runtimeId: string, regionRuntimeId: string): number | undefined {
  const path = parseDinksterRuntimePath(runtimeId)
  const region = parseDinksterRuntimePath(regionRuntimeId)
  if (path === undefined || region === undefined || path.length <= region.length) return undefined
  for (let i = 0; i < region.length - 1; i++) {
    if (path[i]?.nodeId !== region[i]?.nodeId || path[i]?.iteration !== region[i]?.iteration) return undefined
  }
  const regionSegment = region[region.length - 1]!
  const pathSegment = path[region.length - 1]!
  return pathSegment.nodeId === regionSegment.nodeId ? pathSegment.iteration : undefined
}

export function projectRegionIterationLabels(args: {
  readonly regions: Readonly<Record<string, RegionProgress>>
  readonly states: Readonly<Record<string, NodeProgress>>
  readonly scene: Scene
  readonly instancePath: readonly string[] | undefined
  readonly toSource?: Readonly<Record<string, string>> | undefined
  readonly selections?: Readonly<Record<string, number>>
  readonly terminal?: boolean
}): Readonly<Record<string, string>> {
  if (args.instancePath === undefined || Object.keys(args.regions).length === 0) return {}
  const labels: Record<string, string> = {}
  for (const node of args.scene.nodes) {
    if (node.regionKind === undefined) continue
    const regionRuntimeId = regionRuntimeIdForNode(node, args)
    if (regionRuntimeId === undefined) continue
    const region = args.regions[regionRuntimeId]
    if (region === undefined) continue
    const running = Object.entries(args.states)
      .filter(([, progress]) => progress.state === 'running')
      .map(([runtimeId]) => iterationForRegion(runtimeId, regionRuntimeId))
      .filter((iteration): iteration is number => iteration !== undefined)
    const selected = args.terminal ? selectedRegionIteration(region, args.selections?.[regionRuntimeId]) : undefined
    const index = selected === undefined
      ? running.length > 0 ? Math.max(...running) + 1 : region.finishedIterations
      : selected + 1
    if (index === undefined) continue
    const count = region.iterations ?? region.finishedIterations
    labels[node.id] = count === undefined
      ? `iteration ${index}`
      : `iteration ${index} of ${count}`
  }
  return labels
}

export function regionRuntimeIdForNode(node: Scene['nodes'][number], args: {
  readonly scene: Scene
  readonly regions: Readonly<Record<string, RegionProgress>>
  readonly instancePath: readonly string[] | undefined
  readonly toSource?: Readonly<Record<string, string>> | undefined
}): string | undefined {
  // Undefined means navigation provenance is untrustworthy: never guess.
  if (node.source === undefined && args.instancePath === undefined) return undefined
  const target = sceneNodeTarget(args.scene, node)
  const occurrences = occurrencesForView({ instancePath: target.instancePath, runtimeIds: Object.keys(args.regions), toSource: args.toSource })
  return (occurrences.own.get(target.nodeId) ?? [])
    .find((id) => !/\[\d+\]$/.test(id))
}
