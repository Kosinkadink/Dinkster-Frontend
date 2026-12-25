import { outputRowKey, type SceneNode } from '@dinkster/canvas'
import { buildGraphConnectivity, canonicalTypeIdOf, documentNodeResolver, isMessageName, messageName, effectiveOccurrenceTopology, elaborateInterface, elabInputsOf, elabOutputsOf,
  isPortEndpoint, isWidgetTapRef, occurrenceDynamicView, planOccurrenceLinkCommand,
  type CommandInvocation, type Diagnostic, type Json, type LinkEndpoint, type MessageName, type MessageParts, type Occurrence, type SchemaResolver, type TypeExpr, type WorkflowDocument } from '@dinkster/core'
import type { ExecutionLogEntry } from '@dinkster/client'
import type { ProblemFix } from './problem-fixes.js'
import { resolveNodeOccurrence, type NodeProblemKind, type NodeProblemLine } from './problem-display.js'
import { listInputActions, listInputDirection, listInputNames, type ListInputRepair } from './list-input-repairs.js'

/** What a line in the node's box offers; none of them fetches anything by itself. */
export type ProblemBoxAction = ListInputRepair | 'set-secret' | 'replace-secret' | 'trust-machine' | 'edit-field' | 'locate-asset' | 'review-model' | 'model-management' | 'model-storage' | 'apply-problem-fix' | 'check-problem-fix' | 'show-log' | 'dismiss-run' | 'remove-wires' | 'clear-unused-slots'

/** One line in a node's problem box: one cause, with its row's name and its actions. */
export interface ProblemBoxLine {
  readonly key: string
  readonly kind: NodeProblemKind | 'info'
  readonly row?: string
  readonly rowName?: MessageName
  readonly message: string | MessageParts
  readonly actions: readonly ProblemBoxAction[]
  readonly problem?: NodeProblemLine
  readonly fix?: ProblemFix
  readonly wireCount?: number
  readonly listNames?: ReturnType<typeof listInputNames>
}

/** Resolve only this row's current deliveries; drawn names and raw sentences are not identities. */
export function problemWireRemoval(document: WorkflowDocument, resolve: SchemaResolver, diagnostic: Diagnostic): {
  readonly count: number
  readonly invocation: CommandInvocation
} | undefined {
  const occurrence = diagnostic.anchor?.occurrence
  if (occurrence === undefined) return undefined
  const location = resolveNodeOccurrence(document, occurrence)
  const graph = location === undefined ? undefined : document.graphs[location.graphId]
  if (graph === undefined) return undefined
  const ref = diagnostic.code === 'solve.portMissing' ? diagnostic.refs?.find((ref) => ref.nodeId === occurrence.node) : undefined
  const input = diagnostic.code === 'compile.port.unknownInput' ? diagnostic.data?.['input']
    : ref?.direction === 'input' ? ref.portId : undefined
  const output = diagnostic.code === 'compile.port.unknownOutput' ? diagnostic.data?.['output']
    : ref?.direction === 'output' ? ref.portId : undefined
  const tap = diagnostic.code === 'compile.tap.secret' ? diagnostic.data?.['input'] : undefined
  if (typeof input !== 'string' && typeof output !== 'string' && typeof tap !== 'string') return undefined
  const node = graph.nodes[occurrence.node]!
  const schema = documentNodeResolver(document, resolve)(graph.id, node, occurrence.instancePath)
  if (schema === undefined) return undefined
  const view = occurrenceDynamicView(document, resolve, occurrence.instancePath)
  const dynamic = view.dynamic.get(node.id) ?? node.dynamic
  const elaborated = elaborateInterface(schema, { ...node, values: view.values.get(node.id) ?? node.values,
    ...(dynamic === undefined ? {} : { dynamic }) }, buildGraphConnectivity(graph)(node.id), { nodeId: node.id })
  if (typeof input === 'string' && elabInputsOf(elaborated).some((row) => row.address.port === input)) return undefined
  if (typeof output === 'string' && elabOutputsOf(elaborated).some((row) => row.address.port === output)) return undefined
  if (typeof tap === 'string' && !elabInputsOf(elaborated).some((row) => row.address.port === tap && row.spec.secret === true)) return undefined
  const matches = (from: LinkEndpoint, to: LinkEndpoint): boolean =>
    typeof input === 'string' ? isPortEndpoint(to) && to.node === occurrence.node && to.port === input
    : typeof output === 'string' ? isPortEndpoint(from) && from.node === occurrence.node && from.port === output
    : isWidgetTapRef(from) && from.node === occurrence.node && from.tap === tap
  const path = occurrence.instancePath
  if (path.length > 0) {
    const owner: Occurrence = { instancePath: path.slice(0, -1), node: path.at(-1)! }
    const topology = effectiveOccurrenceTopology(document, resolve, owner)
    const links = topology.links.filter((link) => matches(link.from.endpoint, link.to.endpoint))
    if (links.length === 0) return undefined
    const plan = planOccurrenceLinkCommand(document, resolve, {
      command: 'occurrence.link.disconnect', owner, bodyGraph: graph.id, links: links.map((link) => link.identity),
    })
    return plan === undefined ? undefined : { count: links.length, invocation: plan.invocation }
  }
  const links = Object.values(graph.links).filter((link) => matches(link.from, link.to))
  const sinks = Object.values(graph.nets).flatMap((net) => net.sinks.filter((to) => matches(net.source, to))
    .map((to) => ({ netId: net.id, to })))
  const count = links.length + sinks.length
  if (count === 0) return undefined
  return { count, invocation: { command: 'batch', params: { invocations: [
    ...links.map((link) => ({ command: 'link.disconnect', params: { graphId: graph.id, linkId: link.id } })),
    ...sinks.map(({ netId, to }) => ({ command: 'net.disconnectInput', params: { graphId: graph.id, netId, to: to as unknown as Json } })),
  ] } } }
}

/** A row a problem can belong to, in the order the node draws its rows. */
export interface ProblemBoxRow {
  readonly key: string
  readonly name: string
  /** The row holds a field the user can put the cursor in. */
  readonly field: boolean
  readonly secret?: boolean
  /** Canonical type id of the row's pin. */
  readonly type?: string
}

/** Runtime details remain in Log; the node shows only the message and its input row. */
export function runtimeProblemBoxLines(
  errors: readonly Diagnostic[],
  logs: readonly ExecutionLogEntry[],
  level: 'error' | 'warning' | 'info',
  rows: readonly ProblemBoxRow[],
): readonly ProblemBoxLine[] {
  if (level !== 'error') return logs.filter((entry) => entry.level === level).map((entry) => ({
    key: `log-${entry.seq}`,
    kind: level,
    message: level === 'warning' && entry.origin === 'stderr'
      ? entry.message.replace(/^(?:WARNING|ERROR|CRITICAL):[^:\r\n]+:/u, '')
      : entry.message,
    actions: ['show-log', 'dismiss-run'],
  }))
  return errors.map((diagnostic, index) => {
    let message = diagnostic.runtime?.exceptionMessage ?? diagnostic.message
    const prefix = diagnostic.runtime?.exceptionType
    if (prefix !== undefined && message.startsWith(`${prefix}: `)) message = message.slice(prefix.length + 2)
    if (message.startsWith('execution: ')) message = message.slice('execution: '.length)
    const namedInput = /^input ['"]([^'"]+)['"]: /u.exec(message)
    const rejected = diagnostic.runtime?.hints?.find((hint) => hint.code === 'secret-rejected'
      && rows.some((row) => row.key === hint.inputId && row.secret === true))
    const input = rejected?.inputId ?? diagnostic.anchor?.port?.port ?? diagnostic.data?.['inputId'] ?? namedInput?.[1]
    const row = typeof input === 'string' ? rows.find((candidate) => candidate.key === input) : undefined
    if (row !== undefined && namedInput !== null && namedInput[1] === input) message = message.slice(namedInput[0].length)
    return {
      key: `error-${index}`,
      kind: 'error',
      ...(row === undefined ? {} : { row: row.key }),
      message,
      actions: [...(rejected === undefined ? [] : ['replace-secret' as const]), 'show-log', 'dismiss-run'],
      problem: { kind: 'error', diagnostic, ...(row === undefined ? {} : { row: row.key }) },
    }
  })
}

/** The catalog sentence that words a line whose input is its `rowName`, in place of the problem's own message. */
export function problemBoxSentence(diagnostic: Diagnostic): 'problemBox.listIntoSingle' | 'problemBox.singleIntoList' | 'problemBox.required' | undefined {
  return diagnostic.code === 'validation.list-into-scalar' || diagnostic.code === 'solve.listIntoScalar' ? 'problemBox.listIntoSingle'
    : diagnostic.code === 'validation.scalar-into-list' || diagnostic.code === 'solve.scalarIntoList' ? 'problemBox.singleIntoList'
    : diagnostic.code === 'compile.input.missing' && diagnostic.hiddenRequiredField === undefined ? 'problemBox.required' : undefined
}

export const pinType = (type: TypeExpr): { readonly type?: string } => {
  const id = canonicalTypeIdOf(type)
  return id === undefined ? {} : { type: id }
}

/** Visible rows top to bottom, followed by fields hidden by presentation state. */
export function problemBoxRows(node: SceneNode): readonly ProblemBoxRow[] {
  const rows: ProblemBoxRow[] = []
  for (const row of [...node.layout.rows, ...(node.fieldRows ?? [])]) {
    if (row.kind === 'widget') {
      if (rows.some((candidate) => candidate.key === row.valueKey)) continue
      rows.push({ key: row.valueKey, name: row.name ?? row.label, field: true, ...(row.secret === true ? { secret: true } : {}), ...pinType(row.type) })
      if (row.inputId !== row.valueKey) rows.push({ key: row.inputId, name: row.name ?? row.label, field: true, ...(row.secret === true ? { secret: true } : {}), ...pinType(row.type) })
    } else if (row.kind === 'ports') {
      if (row.input !== undefined) rows.push({ key: row.input.portId, name: row.input.name ?? row.input.label, field: false, ...pinType(row.input.type) })
      if (row.output !== undefined) rows.push({ key: outputRowKey(row.output.portId), name: row.output.name ?? row.output.label, field: false, ...pinType(row.output.type) })
    } else if (row.kind === 'fallback') {
      rows.push({ key: row.valueKey, name: row.label, field: false })
    }
  }
  return rows
}

/** Rule identity keeps distinct rules with the same sentence independently actionable. */
export function problemBoxLineKey(problem: NodeProblemLine): string {
  const diagnostic = problem.diagnostic
  const rule = diagnostic.code === 'node.rule.failed' ? diagnostic.data?.['rule'] : undefined
  return JSON.stringify([problem.row ?? null, diagnostic.code, rule ?? diagnostic.message])
}

/**
 * Order a node's problem lines for its box: lines about the node as a whole
 * first, then rows top to bottom, the strongest cause first on each row.
 * A row the node does not draw now (a folded section, a minimized node) keeps
 * its line after the drawn rows, named by `rowName`.
 */
export function problemBoxLines(
  problems: readonly NodeProblemLine[],
  rows: readonly ProblemBoxRow[],
  rowName: (row: string) => string,
  display: (problem: NodeProblemLine) => string | MessageParts = (problem) => problem.diagnostic.message,
  wires?: { readonly document: WorkflowDocument; readonly resolve: SchemaResolver; readonly occurrence?: Occurrence; readonly readOnly?: boolean;
    readonly listRepairs?: ReadonlyMap<string, readonly ListInputRepair[]> },
): readonly (ProblemBoxLine & { readonly kind: NodeProblemKind; readonly problem: NodeProblemLine })[] {
  const order = new Map<string, number>()
  rows.forEach((row, index) => { if (!order.has(row.key)) order.set(row.key, index) })
  const rank = (problem: NodeProblemLine): number =>
    problem.row === undefined ? -1 : order.get(problem.row) ?? rows.length
  const strength = (problem: NodeProblemLine): number => problem.kind === 'error' ? 0 : 1
  return problems
    .map((problem, index) => {
      const rejected = problem.diagnostic.runtime?.hints?.find((hint) => hint.code === 'secret-rejected'
        && rows.some((row) => row.key === hint.inputId && row.secret === true))
      return { key: problemBoxLineKey(problem), problem: rejected?.inputId === undefined ? problem : { ...problem, row: rejected.inputId }, index, rejected }
    })
    .sort((a, b) => rank(a.problem) - rank(b.problem) || strength(a.problem) - strength(b.problem) || a.index - b.index)
    .map(({ key, problem, rejected }) => {
      const row = problem.row === undefined ? undefined : rows.find((candidate) => candidate.key === problem.row)
      const diagnostic = problem.diagnostic
      const nodeMessage = diagnostic.data?.['nodeMessage']
      const anchored = wires?.occurrence === undefined ? diagnostic : { ...diagnostic, anchor: { ...diagnostic.anchor, occurrence: wires.occurrence } }
      const listNames = wires === undefined
        ? typeof diagnostic.data?.['inputName'] === 'string' && typeof diagnostic.data?.['senderName'] === 'string'
          ? { input: diagnostic.data['inputName'], sender: diagnostic.data['senderName'] } : undefined
        : listInputNames(wires.document, wires.resolve, anchored)
      const nodeMessageParts = diagnostic.data?.['nodeMessageParts']
      const name = (text: string): MessageName => {
        const output = problem.row?.startsWith(outputRowKey('')) === true
        return messageName(output ? 'output' : 'input', text, row?.type)
      }
      const removal = wires === undefined || wires.readOnly === true ? undefined : problemWireRemoval(wires.document, wires.resolve,
        wires.occurrence === undefined ? diagnostic : { ...diagnostic, anchor: { ...diagnostic.anchor, occurrence: wires.occurrence } })
      const actions: readonly ProblemBoxAction[] = listInputDirection(diagnostic) !== undefined
        ? wires === undefined || wires.readOnly === true ? [] : wires.listRepairs === undefined
          ? listInputActions(wires.document, wires.resolve, anchored) : wires.listRepairs.get(key) ?? []
        : diagnostic.code === 'secret.required.missing'
        ? ['set-secret']
        : diagnostic.code === 'elab.group.retainedOutputs' ? ['clear-unused-slots']
        : rejected !== undefined ? ['replace-secret']
        : diagnostic.code === 'validation.machine-not-trusted'
          ? typeof diagnostic.data?.['action'] === 'string' && typeof diagnostic.data['machine'] === 'string' ? ['trust-machine'] : []
        : diagnostic.code === 'asset.availability.missing' && typeof diagnostic.data?.['input'] === 'string'
        ? [...(typeof diagnostic.data['kind'] === 'string' && diagnostic.data['kind'].startsWith('model/') ? ['review-model' as const] : []), 'locate-asset']
        : diagnostic.code.startsWith('model.availability.') && typeof diagnostic.data?.['input'] === 'string'
          ? [
            ...(diagnostic.code === 'model.availability.missing' ? ['review-model' as const] : []),
            ...(diagnostic.code === 'model.availability.model-hidden' ? ['model-management' as const] : []),
            ...(diagnostic.code === 'model.availability.folder-disabled' ? ['model-storage' as const] : []),
            'locate-asset',
          ]
        : diagnostic.code === 'mount.unavailable' ? []
        : row?.field === true ? ['edit-field'] : []
      // The list and required sentences are worded by the view and name this input themselves.
      const shownName = problem.row === undefined ? undefined : row?.name || rowName(problem.row) || undefined
      // Without the drawn row, the input the solver's own sentence names.
      const solverName = Array.isArray(nodeMessageParts)
        ? (nodeMessageParts as MessageParts).find((part): part is MessageName => isMessageName(part) && part.kind === 'input') : undefined
      const input = shownName === undefined ? solverName : name(shownName)
      if (problemBoxSentence(diagnostic) !== undefined && input !== undefined) return {
        key,
        kind: problem.kind,
        ...(problem.row === undefined ? {} : { row: problem.row }),
        rowName: input,
        message: display(problem),
        actions: removal === undefined ? actions : ['remove-wires'],
        ...(removal === undefined ? {} : { wireCount: removal.count }),
        ...(listNames === undefined ? {} : { listNames }),
        problem,
      }
      return {
        key,
        kind: problem.kind,
        ...(problem.row === undefined ? {} : {
          row: problem.row,
          ...(shownName === undefined || typeof nodeMessage === 'string' && diagnostic.code !== 'node.rule.failed' && diagnostic.code !== 'asset.availability.missing'
            ? {} : { rowName: name(shownName) }),
        }),
        ...(diagnostic.code === 'compile.input.missing' && diagnostic.hiddenRequiredField !== undefined
          ? { rowName: name(diagnostic.hiddenRequiredField) } : {}),
        // A name the source could not type takes the drawn row's pin type.
        message: Array.isArray(nodeMessageParts) ? (nodeMessageParts as MessageParts).map((part) => isMessageName(part)
          && part.kind === 'input' && part.type === undefined && row?.type !== undefined && part.text === row.name ? { ...part, type: row.type } : part)
          : typeof nodeMessage === 'string' ? nodeMessage : display(problem),
        actions: removal === undefined ? actions : ['remove-wires'],
        ...(removal === undefined ? {} : { wireCount: removal.count }),
        ...(listNames === undefined ? {} : { listNames }),
        problem,
      }
    })
}
