import {
  allRowsOf, asNodeId, buildGraphConnectivity, coreCommandRegistry, createTransactionBuilder,
  documentResolver, effectiveWidgetDefault, elaborateInterface, elabInputsOf, executeCommand,
  type CommandInvocation, type Json, type JsonObject, type SchemaResolver, type WorkflowDocument,
} from '@dinkster/core'

/** Store both sides in ordinary commands so replay needs no schema or edit history. */
export function shapePairEdit(document: WorkflowDocument, edit: CommandInvocation, resolve: SchemaResolver): CommandInvocation {
  const params = edit.params as JsonObject | undefined
  if (edit.command === 'batch' && Array.isArray(params?.invocations)) {
    const edits = params.invocations as unknown as CommandInvocation[]
    if (!edits.some(command => command.command === 'node.setValue' && typeof (command.params as JsonObject)?.value === 'number')) return edit
    const commands = coreCommandRegistry([], resolve)
    const tx = createTransactionBuilder(document, edit.actor)
    const context = { kind: 'initial' as const, schemaResolverFor: (doc: WorkflowDocument) => documentResolver(doc, resolve) }
    const invocations: Json[] = []
    for (const invocation of edits) {
      const command = shapePairEdit(tx.current, invocation, documentResolver(tx.current, resolve))
      invocations.push(command as unknown as Json)
      const definition = commands.get(command.command)
      if (definition === undefined || executeCommand(definition, tx.current, command.params, tx, context)
        .some(diagnostic => diagnostic.severity === 'error')) return edit
    }
    return { ...edit, params: { ...params, invocations } }
  }
  if (edit.command !== 'node.setValue' || typeof params?.graphId !== 'string' || typeof params.nodeId !== 'string'
    || typeof params.inputId !== 'string' || typeof params.value !== 'number' || params.value <= 0) return edit
  const graph = document.graphs[params.graphId]
  const node = graph?.nodes[params.nodeId]
  const schema = node === undefined ? undefined : resolve(node.type)
  if (graph === undefined || node === undefined || schema === undefined) return edit
  if (!allRowsOf(schema.body).some(row => row.kind === 'input' && row.widget?.chain?.behavior === 'follow_picture')) return edit
  const connections = buildGraphConnectivity(graph)(asNodeId(node.id))
  const rows = elabInputsOf(elaborateInterface(schema, node, connections))
  const row = rows.find(row => row.spec.id === params.inputId)
  const chain = row?.spec.widget?.chain
  const pair = chain?.behavior === 'follow_picture' && chain.members.includes(params.inputId)
    ? chain.members.find(member => member !== params.inputId) : undefined
  if (pair === undefined || connections.isInputConnected(params.inputId) || connections.isInputConnected(pair)) return edit
  const other = rows.find(row => row.spec.id === pair)
  if (other?.spec.widget?.chain?.behavior !== 'follow_picture' || row?.spec.widget === undefined
    || !other.spec.widget.chain.members.includes(params.inputId)) return edit
  const previous = node.values[params.inputId] ?? effectiveWidgetDefault(row.spec.widget)
  const otherValue = node.values[pair] ?? effectiveWidgetDefault(other.spec.widget)
  if (previous !== 0 || typeof otherValue !== 'number' || otherValue <= 0) return edit
  return { ...edit, command: 'node.setValues', params: { graphId: params.graphId, nodeId: params.nodeId,
    values: { [params.inputId]: params.value, [pair]: 0 } } }
}
