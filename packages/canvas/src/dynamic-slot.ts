import { canonicalTypeIdOf, typesCompatible, type CommandInvocation, type TypeExpr } from '@dinkster/core'
import type { PinLayout } from './layout.js'
import { sceneNodeTarget, type Scene, type SceneNode } from './scene.js'

export interface SlotVariant {
  readonly key: string
  readonly type: TypeExpr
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
  const typeId = canonicalTypeIdOf(producerType)
  if (typeId === undefined || typeId.includes('*')) return undefined
  const matches = variants.filter((variant) => typesCompatible(producerType, variant.type))
  return matches.length === 1 && matches[0]!.key !== currentSelected ? matches[0]!.key : undefined
}

/**
 * Sets the type choice behind `slot`, drawn on `node`, to `variant`. The
 * choice lives on the node that owns it: a subgraph's use when the choice is
 * exposed through its wall, otherwise the drawn node's document node.
 */
export function slotSpecialization(
  scene: Pick<Scene, 'graphId' | 'occurrence'>,
  node: Pick<SceneNode, 'id' | 'source'>,
  slot: NonNullable<PinLayout['dynamicSlot']>,
  variant: string,
): CommandInvocation {
  const target = slot.owner ?? sceneNodeTarget(scene, node)
  return { command: 'dynamic.specializeSlot', params: { graphId: target.graphId, nodeId: target.nodeId, construct: slot.construct, variant } }
}
