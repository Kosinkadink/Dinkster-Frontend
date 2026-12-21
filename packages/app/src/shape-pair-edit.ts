import {
  allRowsOf, asNodeId, buildGraphConnectivity, coreCommandRegistry, createTransactionBuilder,
  documentResolver, effectiveWidgetDefault, elaborateInterface, elabInputsOf, executeCommand,
  correctNumericValue, numericStepConstraints, numericStepPrecision,
  type CommandInvocation, type Json, type JsonObject, type SchemaResolver, type WorkflowDocument,
} from '@dinkster/core'

/** Store both sides in ordinary commands so replay needs no schema or edit history. */
export function shapePairEdit(document: WorkflowDocument, edit: CommandInvocation, resolve: SchemaResolver, source: 'person' | 'steps' = 'person'): CommandInvocation {
  const params = edit.params as JsonObject | undefined
  if (edit.command === 'batch' && Array.isArray(params?.invocations)) {
    const edits = params.invocations as unknown as CommandInvocation[]
    if (!edits.some(command => command.command === 'node.setValue' && typeof (command.params as JsonObject)?.value === 'number')) return edit
    const commands = coreCommandRegistry([], resolve)
    const tx = createTransactionBuilder(document, edit.actor)
    const context = { kind: 'initial' as const, schemaResolverFor: (doc: WorkflowDocument) => documentResolver(doc, resolve) }
    const invocations: Json[] = []
    for (const invocation of edits) {
      const command = shapePairEdit(tx.current, invocation, documentResolver(tx.current, resolve), source)
      if (command !== invocation && command.command === 'batch') {
        invocations.push(...(command.params as JsonObject).invocations as Json[])
      } else invocations.push(command as unknown as Json)
      const definition = commands.get(command.command)
      if (definition === undefined || executeCommand(definition, tx.current, command.params, tx, context)
        .some(diagnostic => diagnostic.severity === 'error')) return edit
    }
    return { ...edit, params: { ...params, invocations } }
  }
  if (edit.command !== 'node.setValue' || typeof params?.graphId !== 'string' || typeof params.nodeId !== 'string'
    || typeof params.inputId !== 'string' || typeof params.value !== 'number' || !Number.isFinite(params.value)) return edit
  const graph = document.graphs[params.graphId]
  const node = graph?.nodes[params.nodeId]
  const schema = node === undefined ? undefined : resolve(node.type)
  if (graph === undefined || node === undefined || schema === undefined) return edit
  if (!allRowsOf(schema.body).some(row => row.kind === 'input' && row.widget?.chain !== undefined)) return edit
  const connections = buildGraphConnectivity(graph)(asNodeId(node.id))
  const rows = elabInputsOf(elaborateInterface(schema, node, connections))
  const row = rows.find(row => row.spec.id === params.inputId)
  const chain = row?.spec.widget?.chain
  if (chain === undefined || !chain.members.includes(params.inputId) ||
    chain.members.some(member => connections.isInputConnected(member))) return edit
  if (chain.behavior !== 'follow_picture') {
    const key = chain.members[0]!
    const state = node.numberChains?.[key]
    if (state === undefined) return edit
    const members = chain.members.map(id => rows.find(member => member.spec.id === id))
    if (members.some(member => member?.spec.widget === undefined)) return edit
    const values: Record<string, Json> = { [params.inputId]: params.value }
    if (source === 'steps') {
      if (chain.behavior !== 'keep_ratio') return edit
      const pair = members.map(member => member!.spec.id === params.inputId ? params.value
        : node.values[member!.spec.id] ?? effectiveWidgetDefault(member!.spec.widget!))
      return { ...edit, command: 'batch', params: { invocations: [
        edit as unknown as Json,
        { command: 'node.setNumberChain', params: { graphId: params.graphId, nodeId: params.nodeId,
          inputId: key, state: pair.every(value => typeof value === 'number' && value > 0)
            ? { ratio: pair as Json[] } : {} } },
      ] } }
    }
    if (chain.behavior === 'keep_ratio' && state.ratio === undefined) {
      const pair = members.map(member => member!.spec.id === params.inputId ? params.value
        : node.values[member!.spec.id] ?? effectiveWidgetDefault(member!.spec.widget!))
      if (!pair.every(value => typeof value === 'number' && value > 0)) return edit
      return { ...edit, command: 'batch', params: { invocations: [
        { command: 'node.setNumberChain', params: { graphId: params.graphId, nodeId: params.nodeId,
          inputId: key, state: { ratio: pair as Json[] } } },
        edit as unknown as Json,
      ] } }
    }
    const changedIndex = chain.members.indexOf(params.inputId)
    for (const [index, member] of members.entries()) {
      if (index === changedIndex) continue
      const raw = chain.behavior === 'share_number' ? params.value
        : params.value * state.ratio![index]! / state.ratio![changedIndex]!
      const constraints = numericStepConstraints(member!.spec.widget!)
      const stepped = constraints.integer ? raw
        : Number((Math.round(raw / constraints.step) * constraints.step).toFixed(numericStepPrecision(constraints.step)))
      const corrected = correctNumericValue(stepped, constraints, true)
      if (corrected === undefined) return edit
      values[member!.spec.id] = corrected
    }
    return { ...edit, command: 'node.setValues', params: { graphId: params.graphId, nodeId: params.nodeId, values } }
  }
  if (source === 'steps' || params.value <= 0) return edit
  const pair = chain?.behavior === 'follow_picture' && chain.members.includes(params.inputId)
    ? chain.members.find(member => member !== params.inputId) : undefined
  if (pair === undefined || connections.isInputConnected(params.inputId) || connections.isInputConnected(pair)) return edit
  const other = rows.find(row => row.spec.id === pair)
  if (other?.spec.widget?.chain?.behavior !== 'follow_picture' || row?.spec.widget === undefined
    || !other.spec.widget.chain.members.includes(params.inputId)) return edit
  const previous = node.values[params.inputId] ?? effectiveWidgetDefault(row.spec.widget)
  const otherValue = node.values[pair] ?? effectiveWidgetDefault(other.spec.widget)
  // Omission can mean the source size in a saved pair. Store the chain's zero
  // when sizing it, even if the unedited side already displays as automatic.
  const follow = other.spec.automatic !== undefined && node.values[pair] === undefined && otherValue === 0
  if (!follow && (previous !== 0 || typeof otherValue !== 'number' || otherValue <= 0)) return edit
  return { ...edit, command: 'node.setValues', params: { graphId: params.graphId, nodeId: params.nodeId,
    values: { [params.inputId]: params.value, [pair]: 0 } } }
}
