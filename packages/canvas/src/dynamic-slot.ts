import {
  canonicalTypeIdOf,
  typesCompatible,
  type CommandInvocation,
  type TypeExpr,
} from "@dinkster/core";
import type { Scene, SceneNode } from "./scene.js";

export interface SlotVariant {
  readonly key: string;
  readonly type: TypeExpr;
}

export interface SceneNodeTarget {
  readonly graphId: string;
  readonly nodeId: string;
  readonly instancePath?: readonly string[];
}

/**
 * Resolve any drawn `SceneNode` (top-level, full-tab subgraph, or open-in-place
 * frame-scoped `["frame", frameId, "node", childId]`) to its authoritative
 * document `{ graphId, nodeId, instancePath }`.
 */
export function sceneNodeTarget(
  sceneGraphId: string,
  node: Pick<SceneNode, "id" | "source">,
  fallbackInstancePath?: readonly string[],
): SceneNodeTarget {
  const instancePath = node.source?.instancePath ?? fallbackInstancePath;
  return {
    graphId: node.source?.graphId ?? sceneGraphId,
    nodeId: node.source?.nodeId ?? node.id,
    ...(instancePath === undefined ? {} : { instancePath }),
  };
}

/**
 * Find a `SceneNode` in `scene` by either its raw scene id (`["frame", ...]`)
 * or its routed document `(graphId, nodeId)` target after `commandForScene`.
 */
export function findSceneNodeForTarget(
  scene: Pick<Scene, "graphId" | "nodes">,
  graphId: string | undefined,
  nodeId: string,
): SceneNode | undefined {
  const direct = scene.nodes.find((node) => node.id === nodeId);
  if (
    direct !== undefined &&
    (graphId === undefined ||
      (direct.source?.graphId ?? scene.graphId) === graphId)
  ) {
    return direct;
  }
  const targetGraph = graphId ?? scene.graphId;
  return scene.nodes.find(
    (node) =>
      (node.source?.graphId ?? scene.graphId) === targetGraph &&
      (node.source?.nodeId ?? node.id) === nodeId,
  );
}

/**
 * Pick only from a stable solved type. This deliberately abstains rather than
 * guessing because the persisted choice must reproduce the user's gesture.
 */
export function autoSpecialization(
  producerType: TypeExpr,
  variants: readonly SlotVariant[],
  currentSelected: string | undefined,
): string | undefined {
  const typeId = canonicalTypeIdOf(producerType);
  if (typeId === undefined || typeId.includes("*")) return undefined;
  const matches = variants.filter((variant) =>
    typesCompatible(producerType, variant.type),
  );
  return matches.length === 1 && matches[0]!.key !== currentSelected
    ? matches[0]!.key
    : undefined;
}

/**
 * Specialize an inner `TypeChoice` / `DynamicSlot` target node before a cross-wall
 * `commandForScene` exposure replaces the inner node endpoint with the frame's wall pin.
 */
export function crossWallSlotSpecialization(
  scene: Pick<Scene, "graphId" | "nodes">,
  toSceneNodeId: string,
  toPort: string,
  incomingType: TypeExpr | undefined,
): CommandInvocation | undefined {
  if (incomingType === undefined) return undefined;
  const node = scene.nodes.find((candidate) => candidate.id === toSceneNodeId);
  const pin = node?.layout.pins.find(
    (p) =>
      p.direction === "in" && p.address.port === toPort && p.widgetTap !== true,
  );
  const slot = pin?.dynamicSlot;
  if (node === undefined || slot === undefined) return undefined;
  const variant = autoSpecialization(
    incomingType,
    slot.variants,
    slot.selected,
  );
  if (variant === undefined) return undefined;
  const target = sceneNodeTarget(scene.graphId, node);
  return {
    command: "dynamic.specializeSlot",
    params: {
      graphId: slot.owner?.graphId ?? target.graphId,
      nodeId: slot.owner?.nodeId ?? target.nodeId,
      construct: slot.construct,
      variant,
    },
  };
}
