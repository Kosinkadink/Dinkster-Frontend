import type { Json, WorkflowDocument } from '../format/document.js'
import { asNodeId } from '../ids.js'
import { initialDynamicStateOf, initialValuesOf } from '../schema/body.js'
import { parseDinksterSchema } from '../schema/dinkster-wire.js'
import type { ReplacementRule } from './model.js'
import { isReplacementRule } from './model.js'
import { planReplacement, type ReplacementPlanResult, type ReplacementSchemaResolver } from './plan.js'

/** Apply the migration mapping to its declared source defaults, without adding a source node. */
export function planPresetInsertion(
  document: WorkflowDocument,
  graphId: string,
  nodeId: string,
  rule: ReplacementRule,
  resolve: ReplacementSchemaResolver,
): ReplacementPlanResult {
  if (rule.preset === undefined || !isReplacementRule(rule)) return { diagnostics: [] }
  const source = parseDinksterSchema(rule.from, { body: rule.sourceBody }, { historicalInputIds: true })
  const graph = document.graphs[graphId]
  if (source.schema === undefined || graph === undefined) return { diagnostics: source.diagnostics }
  const values = initialValuesOf(source.schema) as Record<string, Json>
  const node = {
    id: asNodeId(nodeId), type: rule.from, values,
    dynamic: initialDynamicStateOf(source.schema, values),
  }
  const { boundary: _boundary, ...scratchGraph } = graph
  const presetResolve: ReplacementSchemaResolver = Object.assign(
    (type: string, role: 'source' | 'target') => role === 'source' && type === rule.from
      ? source.schema : resolve(type, role),
    {
      ...(resolve.typeAcceptance === undefined ? {} : { typeAcceptance: resolve.typeAcceptance }),
      ...(resolve.typeDisplayNames === undefined ? {} : { typeDisplayNames: resolve.typeDisplayNames }),
    },
  )
  return planReplacement({
    ...document,
    graphs: { ...document.graphs, [graphId]: {
      ...scratchGraph, nodes: { [nodeId]: node }, links: {}, nets: {}, reroutes: {},
    } },
  }, graphId, nodeId, rule, presetResolve)
}
