/**
 * Framework-free badge-popover content resolvers: the data each node-badge
 * popover branch renders, derived from plain document/registry state. Kept
 * out of BadgePopover.tsx so unit tests (node environment, no Solid
 * transform) can pin them directly - same split as menu-target.ts.
 *
 * The host wraps these with its reactive document and registry state;
 * nothing here reads a signal.
 */

import {
  resolveDeprecationPointer,
  subgraphDefIdOf,
  type NodeSchema,
  type MessageParams,
  type ResolvedDeprecationPointer,
  type ReplacementScanItem,
  type WorkflowDocument,
} from '@dinkster/core'

// -- subgraph badge -----------------------------------------------------------

export interface SubgraphBadgeInfo {
  readonly defId: string
  readonly name: string
  readonly nodeCount: number
}

/** Subgraph badge popover content; undefined when the definition is missing. */
export function subgraphBadgeInfo(
  doc: WorkflowDocument,
  graphId: string,
  nodeId: string,
): SubgraphBadgeInfo | undefined {
  const node = doc.graphs[graphId]?.nodes[nodeId]
  const defId = node ? subgraphDefIdOf(node.type) : undefined
  const def = defId ? doc.graphs[defId] : undefined
  if (!defId || !def) return undefined
  return { defId, name: def.name, nodeCount: Object.keys(def.nodes).length }
}

// -- deprecation badge --------------------------------------------------------

export interface DeprecationBadgeInfo {
  readonly type: string
  readonly name: string
  readonly targetName?: string
  readonly pointerName?: string
  readonly unresolved: boolean
  readonly item?: ReplacementScanItem
  readonly deprecation: NodeSchema['deprecation']
  /** Name-only successor pointer, resolved transitively (display guidance). */
  readonly pointer: ResolvedDeprecationPointer | undefined
}

/**
 * Deprecation badge popover content; undefined when the node is missing.
 */
export function deprecationBadgeInfo(args: {
  readonly doc: WorkflowDocument
  readonly graphId: string
  readonly nodeId: string
  readonly resolve: ((type: string) => NodeSchema | undefined) | undefined
  readonly item?: ReplacementScanItem
}): DeprecationBadgeInfo | undefined {
  const { doc, graphId, nodeId, resolve } = args
  const node = doc.graphs[graphId]?.nodes[nodeId]
  if (node === undefined) return undefined
  const type = node.type
  const schema = resolve?.(type)
  const pointer = schema && resolve ? resolveDeprecationPointer(schema, resolve) : undefined
  return {
    type,
    name: node.title || schema?.displayName || type,
    ...(args.item === undefined ? {} : { targetName: resolve?.(args.item.terminalType)?.displayName ?? args.item.terminalType }),
    unresolved: args.item?.status === 'cycle' || pointer?.status === 'cycle',
    ...(pointer === undefined || pointer.status === 'cycle' ? {} : { pointerName: resolve?.(pointer.terminal)?.displayName ?? pointer.terminal }),
    ...(args.item === undefined ? {} : { item: args.item }),
    deprecation: schema?.deprecation,
    // Name-only successor pointer, resolved transitively (A -> B -> C
    // shows C). Display guidance only, never an executable mapping.
    pointer,
  }
}

export function replacementGuidance(
  info: DeprecationBadgeInfo,
  message: (key: string, params?: MessageParams) => string,
): string {
  if (info.unresolved) return message('conversion.unresolved')
  if (!info.pointerName) return message('conversion.noReplacement')
  return message(info.pointer?.status === 'dangling' ? 'conversion.notInstalled' : 'conversion.manual', {
    name: info.pointerName,
  })
}
