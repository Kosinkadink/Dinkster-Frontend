import { switchChoiceKey, type CommandInvocation, type Json, type MaterializeFrame } from '@dinkster/core'
import type { EditorTarget } from './WidgetEditorController.js'

/** Materialization and its triggering write must remain one undoable command. */
export function withMaterializeFrames(
  graphId: string,
  nodeId: string,
  frames: readonly MaterializeFrame[] | undefined,
  action: CommandInvocation,
): CommandInvocation {
  if (frames === undefined || frames.length === 0) return action
  return {
    command: 'batch',
    params: {
      invocations: [
        {
          command: 'dynamic.materialize',
          params: {
            graphId,
            nodeId,
            frames: frames.map((frame) => ({ ...frame, members: [...frame.members] })),
          },
        },
        { command: action.command, params: action.params },
      ],
    },
  } as CommandInvocation
}

/** Build an input write independently of an editor's mounted lifetime. */
export function widgetInputValueCommand(
  graphId: string,
  target: Extract<EditorTarget, { kind: 'input' }>,
  value: Json,
): CommandInvocation {
  const owner = target.familyOwner
  if (target.generatePolicy) return {
    command: 'node.setGeneratePolicy',
    params: { graphId, nodeId: target.nodeId, policy: value === 'onChange' ? null : value },
  }
  if (target.repeatBinding === true) return {
    command: 'region.setBinding', params: { graphId: owner?.graphId ?? graphId,
      nodeId: owner?.nodeId ?? target.nodeId, binding: String(value) },
  }
  if (target.repeatPin !== undefined) {
    const carry = target.repeatPin.carryChoices?.find((choice) => choice.value === value)
    if (carry !== undefined) return carry.invocation
    const { side, port } = target.repeatPin
    return {
      command: side === 'in' ? 'region.setPortRole' : 'region.setOutputRole',
      params: { graphId: owner?.graphId ?? graphId, nodeId: owner?.nodeId ?? target.nodeId,
        ...(side === 'in' ? { side: 'input', portId: port } : { outputId: port }), role: String(value) },
    }
  }
  if (target.selector === undefined) {
    return withMaterializeFrames(owner?.graphId ?? graphId, owner?.nodeId ?? target.nodeId, target.materialize, {
      command: 'node.setValue',
      params: {
        graphId: owner?.graphId ?? graphId,
        nodeId: owner?.nodeId ?? target.nodeId,
        inputId: owner?.valueKey ?? target.valueKey,
        value,
      },
    })
  }
  // An off/on choice drawn as the switch writes true or false for its key.
  const option = typeof value === 'boolean' ? switchChoiceKey(value) : String(value)
  // A choice shown whole on a subgraph node is picked on that node.
  if (owner?.valueKey !== undefined) {
    return withMaterializeFrames(owner.graphId, owner.nodeId, target.materialize, {
      command: 'dynamic.selectOption',
      params: { graphId: owner.graphId, nodeId: owner.nodeId, construct: owner.valueKey, option },
    })
  }
  return withMaterializeFrames(graphId, target.nodeId, target.materialize, {
    command: 'dynamic.selectOption',
    params: {
      graphId,
      nodeId: target.nodeId,
      construct: target.selector.construct,
      option,
    },
  })
}
