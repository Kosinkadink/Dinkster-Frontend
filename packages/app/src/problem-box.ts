import { outputRowKey, type SceneNode } from '@dinkster/canvas'
import type { Diagnostic } from '@dinkster/core'
import type { ExecutionLogEntry } from '@dinkster/client'
import type { ProblemFix } from './problem-fixes.js'
import type { NodeProblemKind, NodeProblemLine } from './problem-display.js'

/** What a line in the node's box offers; none of them fetches anything by itself. */
export type ProblemBoxAction = 'set-secret' | 'replace-secret' | 'trust-machine' | 'edit-field' | 'locate-asset' | 'review-model' | 'model-management' | 'model-storage' | 'apply-problem-fix' | 'check-problem-fix' | 'show-log' | 'dismiss-run' | 'clear-unused-slots'

/** One line in a node's problem box: one cause, with its row's name and its actions. */
export interface ProblemBoxLine {
  readonly key: string
  readonly kind: NodeProblemKind | 'info'
  readonly row?: string
  readonly rowName?: string
  readonly message: string
  readonly actions: readonly ProblemBoxAction[]
  readonly problem?: NodeProblemLine
  readonly fix?: ProblemFix
}

/** A row a problem can belong to, in the order the node draws its rows. */
export interface ProblemBoxRow {
  readonly key: string
  readonly name: string
  /** The row holds a field the user can put the cursor in. */
  readonly field: boolean
  readonly secret?: boolean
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
    message: entry.message,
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

/** Visible rows top to bottom, followed by fields hidden by presentation state. */
export function problemBoxRows(node: SceneNode): readonly ProblemBoxRow[] {
  const rows: ProblemBoxRow[] = []
  for (const row of [...node.layout.rows, ...(node.fieldRows ?? [])]) {
    if (row.kind === 'widget') {
      if (rows.some((candidate) => candidate.key === row.valueKey)) continue
      rows.push({ key: row.valueKey, name: row.name ?? row.label, field: true, ...(row.secret === true ? { secret: true } : {}) })
      if (row.inputId !== row.valueKey) rows.push({ key: row.inputId, name: row.name ?? row.label, field: true, ...(row.secret === true ? { secret: true } : {}) })
    } else if (row.kind === 'ports') {
      if (row.input !== undefined) rows.push({ key: row.input.portId, name: row.input.name ?? row.input.label, field: false })
      if (row.output !== undefined) rows.push({ key: outputRowKey(row.output.portId), name: row.output.name ?? row.output.label, field: false })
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
  display: (problem: NodeProblemLine) => string = (problem) => problem.diagnostic.message,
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
      const actions: ProblemBoxAction[] = diagnostic.code === 'secret.required.missing'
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
      return {
        key,
        kind: problem.kind,
        ...(problem.row === undefined ? {} : {
          row: problem.row,
          ...(typeof nodeMessage === 'string' && diagnostic.code !== 'node.rule.failed' && diagnostic.code !== 'asset.availability.missing'
            ? {} : { rowName: row?.name ?? rowName(problem.row) }),
        }),
        ...(diagnostic.code === 'compile.input.missing' && diagnostic.hiddenRequiredField !== undefined
          ? { rowName: diagnostic.hiddenRequiredField } : {}),
        message: typeof nodeMessage === 'string' ? nodeMessage : display(problem),
        actions,
        problem,
      }
    })
}
