import {
  asPortId, compile, effectiveOccurrenceTopology, effectiveTopologyDrivesPort, inputsOf, isPortEndpoint,
  occurrenceDynamicView, occurrenceWalker, parseOccurrenceKey, schemaForEditorRole, type CompileArtifact, type WorkflowDocument,
  type CompileInput, type SchemaResolver, type SelectorChoice, type VirtualNodeKind,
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
export function prepareWorkflow(input: CompileInput, choices?: readonly SelectorChoice[]) {
  return compile({
    ...input,
    ...(choices === undefined ? {} : {
      candidateOverride: ({ graph, selector }) => choices.find(choice => choice.graph === graph && choice.selector === selector)?.candidate,
    }),
    pickCandidate: input.pickCandidate ?? (({ count }) => Math.floor(Math.random() * count)),
  })
}
