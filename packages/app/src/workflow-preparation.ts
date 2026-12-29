import {
  asPortId, buildGraphConnectivity, compile, diag, elaborateInterface, elabInputsOf, effectiveOccurrenceTopology, effectiveTopologyDrivesPort, inputsOf, isPortEndpoint,
  occurrenceDynamicView, occurrenceWalker, parseOccurrenceKey, schemaForEditorRole, type CompileArtifact, type WorkflowDocument,
  t, valueKeyOf, type CompileInput, type Diagnostic, type SchemaResolver, type SelectorChoice, type VirtualNodeKind,
} from '@dinkster/core'
import type { SchemaRegistry } from '@dinkster/client'
import { videoInputFacts } from './video-frames.js'
import { resolveNodeOccurrence } from './problem-display.js'

/** Only an undriven input captures. A promoted value can belong to an enclosing instance. */
export function queueCaptureTargets(document: WorkflowDocument, resolve: SchemaResolver, artifact: CompileArtifact, widgetType: string) {
  return Object.entries(artifact.prompt).flatMap(([runtimeId, node]) => {
    const schema = resolve(node.class_type)
    const input = schema && inputsOf(schema).find(item => item.widget?.widgetType === widgetType)
    if (!input || Array.isArray(node.inputs[input.id])) return []
    const occurrence = parseOccurrenceKey(artifact.provenance.toSource[runtimeId]!)
    const { instancePath, node: nodeId } = occurrence
    const location = resolveNodeOccurrence(document, occurrence)!
    const graph = document.graphs[location.graphId]!
    const target = { node: nodeId, port: asPortId(input.id) }
    if (!instancePath.length) {
      if (Object.values(graph.links).some(link => isPortEndpoint(link.to) && link.to.node === nodeId && link.to.port === target.port) ||
          Object.values(graph.nets).some(net => net.sinks.some(sink => sink.node === nodeId && sink.port === target.port))) return []
    } else {
      const topology = effectiveOccurrenceTopology(document, resolve, { instancePath: instancePath.slice(0, -1), node: instancePath.at(-1)! })
      if (effectiveTopologyDrivesPort(topology, graph.id, instancePath, target)) return []
    }
    const view = occurrenceDynamicView(document, resolve, instancePath)
    const owner = view.valueOwners.get(nodeId)?.get(input.id) ?? { graphId: location.graphId, nodeId, valueKey: input.id }
    return [{ node, input, location, nodeId, owner, occurrence, runtimeId }]
  })
}

export function virtualResolver(fallback: SchemaResolver, kinds: ReadonlyMap<string, VirtualNodeKind>): SchemaResolver {
  const resolve = Object.assign((type: string) => kinds.get(type)?.schema ?? fallback(type), {
    typeAcceptance: () => fallback.typeAcceptance?.(),
    forEditorRole: (role: string) => schemaForEditorRole([...kinds.values()].map(kind => kind.schema), role) ?? fallback.forEditorRole?.(role),
  })
  return Object.defineProperty(resolve, 'typeDisplayNames', { get: () => fallback.typeDisplayNames })
}

/** A saved document has the same inputs as a newly opened tab, without retained run estimates. */
export function workflowCompileInput(registry: SchemaRegistry, input: Omit<CompileInput, 'schemaHash' | 'graphFeatures'>): CompileInput {
  const { document, fileFacts } = input
  return {
    ...input,
    schemaHash: registry.hash,
    ...(registry.graphFeatures ? { graphFeatures: registry.graphFeatures } : {}),
    ...(fileFacts && !input.inputFacts ? {
      inputFacts: (at, nodeId, inputId) => videoInputFacts(occurrenceWalker(document, registry.resolve), fileFacts, { ...at, nodeId, inputId }),
    } : {}),
  }
}

/** Roll once per queue action. A capture or fact refresh reuses the recorded branch. */
export function prepareWorkflow(input: CompileInput, choices?: readonly SelectorChoice[], requireLookupAnswers = false) {
  const result = compile({
    ...input,
    ...(choices === undefined ? {} : {
      candidateOverride: ({ graph, selector }) => choices.find(choice => choice.graph === graph && choice.selector === selector)?.candidate,
    }),
    pickCandidate: input.pickCandidate ?? (({ count }) => Math.floor(Math.random() * count)),
  })
  if (!requireLookupAnswers || !result.ok) return result
  const { artifact } = result
  const walker = occurrenceWalker(artifact.snapshot, input.resolve)
  const diagnostics: Diagnostic[] = []
  // Only emitted occurrences need validation. Notes, completions and display
  // formatting do not make an otherwise self-contained execution depend on a lookup.
  for (const source of new Set(Object.values(artifact.provenance.toSource))) {
    const occurrence = parseOccurrenceKey(source)
    const location = resolveNodeOccurrence(artifact.snapshot, occurrence)
    if (!location) continue
    const at = { graphId: location.graphId, instancePath: occurrence.instancePath }
    const found = walker.nodeOf({ ...at, nodeId: occurrence.node })
    const graph = walker.graphOf(at)
    if (!found || !graph) continue
    const connectivity = buildGraphConnectivity(graph)(occurrence.node)
    const face = elaborateInterface(found.schema, found.node, connectivity, {
      promoteGhosts: false,
      ...(input.lookupAnswers === undefined ? {} : { lookupAnswers: input.lookupAnswers }),
      ...(input.fileFacts === undefined ? {} : { fileFacts: input.fileFacts }),
      inputFacts: path => input.inputFacts?.(at, occurrence.node, path),
    })
    for (const field of elabInputsOf(face)) {
      if (field.apiName === undefined || field.spec.sent === false || field.kept !== undefined || field.inactiveOption ||
          connectivity.isInputConnected(field.address.port)) continue
      const constraints = ['options', 'min', 'max', 'step', 'offset'] as const
      const missing = constraints.some(key => {
        const state = field.looked?.[key]
        return state !== undefined && (state.state !== 'ready' || state.refreshing === true)
      }) || field.requiredLookupUnresolved || field.requiredLookupDependencies?.some(({ call }) =>
        input.lookupAnswers?.(call.lookup, call.args, call.nodeType ?? found.schema.type)?.state !== 'ready') ||
        (field.automatic?.call !== undefined &&
          input.lookupAnswers?.(field.automatic.call.lookup, field.automatic.call.args,
            field.automatic.call.nodeType ?? found.schema.type)?.state !== 'ready') ||
        (field.automatic !== undefined && field.spec.automatic !== undefined && 'lookup' in field.spec.automatic &&
          (field.automatic.state !== 'worked-out' || field.automatic.kept !== undefined))
      if (!missing) continue
      diagnostics.push(diag('error', 'validation', 'submit.lookupRequired', t('diagnostic.runLookupRequired', {
        node: found.node.title ?? found.schema.displayName, field: field.spec.displayName ?? field.spec.id,
      }), { anchor: { occurrence }, refs: [{ graphId: location.graphId, nodeId: occurrence.node, valueKey: valueKeyOf(field) }] }))
    }
  }
  return diagnostics.length ? { ok: false as const, diagnostics } : result
}
