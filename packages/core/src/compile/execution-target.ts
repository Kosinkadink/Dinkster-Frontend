import {
  normalizeExecutionTarget,
  type GraphDef,
  type NodeData,
  type WorkflowDocument,
} from "../format/document.js";
import type { Occurrence } from "../ids.js";
import { subgraphDefIdOf } from "../invariants.js";

export interface ResolvedExecutionTarget {
  readonly raw: string | undefined;
  readonly normalized: string | undefined;
}

/**
 * Walk `doc.root` down `occ.instancePath` to `leafNode` to compute the effective
 * execution target. Call-site `executionTarget` overrides a subgraph definition's
 * default `executionTarget`, and an inner `'auto'` resets any inherited target.
 */
export function resolveOccurrenceExecutionTarget(
  doc: WorkflowDocument,
  occ: Occurrence,
  leafNode: NodeData,
  leafChild?: GraphDef,
): ResolvedExecutionTarget {
  let raw = doc.graphs[doc.root]?.executionTarget;
  let currentGraphId: string = doc.root;
  for (const callNodeId of occ.instancePath) {
    const callNode = doc.graphs[currentGraphId]?.nodes[callNodeId];
    const childId = callNode ? subgraphDefIdOf(callNode.type) : undefined;
    const childGraph = childId ? doc.graphs[childId] : undefined;
    const hop =
      callNode?.region?.executionTarget ??
      callNode?.executionTarget ??
      childGraph?.executionTarget;
    if (hop !== undefined) raw = hop;
    if (childId === undefined) break;
    currentGraphId = childId;
  }
  const leafHop =
    leafNode.region?.executionTarget ??
    leafNode.executionTarget ??
    leafChild?.executionTarget;
  if (leafHop !== undefined) raw = leafHop;
  return { raw, normalized: normalizeExecutionTarget(raw) };
}

export function recordFlattenedPlacement(
  out: Record<string, string>,
  path: string,
  target: ResolvedExecutionTarget,
  inheritedRegionTarget?: string,
): void {
  if (target.normalized === inheritedRegionTarget) return;
  if (target.normalized !== undefined) out[path] = target.normalized;
  else if (inheritedRegionTarget !== undefined && target.raw === "auto")
    out[path] = "auto";
}

export function buildEffectivePlacement(
  doc: WorkflowDocument,
  lowered: Record<string, string>,
  flatNodes: Iterable<{
    readonly runtimeId: string;
    readonly occ: Occurrence;
    readonly node: NodeData;
  }>,
  included: ReadonlySet<string>,
  regionIds: ReadonlySet<string>,
  hasNativeGraph: boolean,
  explicit?: Readonly<Record<string, string>>,
): Record<string, string> {
  if (!hasNativeGraph) {
    for (const fn of flatNodes) {
      if (!included.has(fn.runtimeId) || regionIds.has(fn.runtimeId)) continue;
      const target = resolveOccurrenceExecutionTarget(
        doc,
        fn.occ,
        fn.node,
      ).normalized;
      if (target !== undefined) lowered[fn.runtimeId] = target;
    }
  }
  return { ...lowered, ...(explicit ?? {}) };
}

export function deepFreeze<T>(value: T, seen = new Set<object>()): T {
  // Always walk children: Object.isFrozen only proves the ROOT is frozen; a
  // partially-frozen tree short-circuited here would be wrongly treated as
  // deeply immutable. The per-call `seen` set (NOT isFrozen) dedupes so
  // shared subtrees walk once and a cycle (structuredClone preserves them)
  // terminates instead of overflowing the stack.
  if (value !== null && typeof value === "object" && !seen.has(value)) {
    seen.add(value);
    for (const v of Object.values(value as Record<string, unknown>))
      deepFreeze(v, seen);
    Object.freeze(value);
  }
  return value;
}
