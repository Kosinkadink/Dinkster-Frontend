import { packSource, placeBlueprint } from './blueprint-search.js'
import { boundaryItems, inputsOf, outputsOf,
  type CommandInvocation, type Diagnostic, type Json, type PackBlueprintDescriptor, type WorkflowDocument } from '@dinkster/core'
import type { BlueprintFailure, DinksterConnection, SchemaRegistry } from '@dinkster/client'
import { BlueprintBodyCache, blueprintFailureDiagnostic } from './blueprints.js'

export function blueprintReplacements(registry: SchemaRegistry) {
  const rules = new Map<string, { packId: string; descriptor: PackBlueprintDescriptor }>()
  for (const [packId, pack] of registry.packs ?? []) {
    for (const descriptor of pack.blueprints ?? []) {
      const from = descriptor.replaces
      if (!from || registry.schemas.get(from)?.pack !== packId ||
        descriptor.unlessNodes?.some(type => registry.schemas.has(type))) continue
      rules.set(from, { packId, descriptor })
    }
  }
  return rules
}

/** Resolve only referenced bodies, after legacy names and widget positions have been mapped. */
export async function planBlueprintReplacements(document: WorkflowDocument, registry: SchemaRegistry,
  connection: Pick<DinksterConnection, 'fetchBlueprintBody'>, onlyNodes?: ReadonlySet<string>) {
  const rules = blueprintReplacements(registry)
  const invocations: CommandInvocation[] = []
  const diagnostics: Diagnostic[] = []
  if (!rules.size) return { diagnostics, invocation: undefined }
  const bodies = new BlueprintBodyCache()
  const graphs = { ...document.graphs }
  for (const graph of Object.values(document.graphs)) {
    for (const node of Object.values(graph.nodes)) {
      const rule = rules.get(node.type)
      if (!rule || node.virtual || (onlyNodes && !onlyNodes.has(JSON.stringify([graph.id, node.id])))) continue
      const { descriptor, packId } = rule
      let cause: BlueprintFailure | undefined
      const body = await bodies.load(connection, packId, descriptor.id, descriptor.digest, reason => { cause = reason })
      const copy = body && placeBlueprint({ ...document, graphs }, body, packSource(packId, descriptor))
      const boundary = body?.graphs[body.root]?.boundary
      const schema = registry.schemas.get(node.type)!
      const matches = (side: 'inputs' | 'outputs', ports: readonly { id: string }[]) => {
        const ids = new Set(boundaryItems(boundary, side).map(item => item.id))
        return ids.size === ports.length && ports.every(port => ids.has(port.id))
      }
      if (!copy?.ok || !matches('inputs', inputsOf(schema)) || !matches('outputs', outputsOf(schema))) {
        diagnostics.push(blueprintFailureDiagnostic(body ? 'materialize-failed' : 'no-body', descriptor.name, packId, cause)!)
        continue
      }
      Object.assign(graphs, copy.graphs)
      invocations.push({ command: 'subgraph.import', params: { graphs: copy.graphs, view: copy.view,
        replace: { graphId: graph.id, nodeId: node.id, from: node.type, rootId: copy.rootId } } as unknown as Json })
    }
  }
  return { diagnostics, invocation: invocations.length ? { command: 'batch', params: { invocations } as unknown as Json } : undefined }
}
