/**
 * The node's problem box in the editor: the product's ProblemBox with the
 * app's wording. The host owns where it hangs, when it opens and closes, and
 * what an action does.
 */

import { ProblemBox, type ProblemBoxViewLine } from '@dinkster/ui'
import type { LucideIcon } from 'lucide-solid'
import X from 'lucide-solid/icons/x'
import Download from 'lucide-solid/icons/download'
import FileSearch from 'lucide-solid/icons/file-search'
import FolderOpen from 'lucide-solid/icons/folder-open'
import KeyRound from 'lucide-solid/icons/key-round'
import Pencil from 'lucide-solid/icons/pencil'
import ScrollText from 'lucide-solid/icons/scroll-text'
import ShieldCheck from 'lucide-solid/icons/shield-check'
import Unplug from 'lucide-solid/icons/unplug'
import Repeat from 'lucide-solid/icons/repeat'
import List from 'lucide-solid/icons/list'
import ListFilter from 'lucide-solid/icons/list-filter'
import { messageName } from '@dinkster/core'
import { useAppMessage, useAppNames } from './locale.js'
import { problemBoxSentence, type ProblemBoxAction, type ProblemBoxLine } from './problem-box.js'
import { problemFixDescription, problemFixIcon, problemFixLabel, problemFixLabels, problemFixMessage } from './problem-fixes.js'

export function problemBoxViewLines(lines: readonly ProblemBoxLine[], message: ReturnType<typeof useAppMessage>,
  names: ReturnType<typeof useAppNames>): readonly ProblemBoxViewLine[] {
  const actionLabel = (action: ProblemBoxAction): string => action === 'set-secret'
    ? message('problems.action.setSecret')
    : action === 'replace-secret' ? message('problems.action.replaceSecret')
    : action === 'trust-machine' ? message('problems.action.trustMachine')
    : action === 'edit-field' ? message('problemBox.editField')
    : action === 'repeat-items' ? message('problemBox.repeatItems')
    : action === 'use-one-item' ? message('problemBox.useOneItem')
    : action === 'put-in-list' ? message('problemBox.putInList')
    : action === 'review-model' ? message('problems.action.reviewModel')
    : action === 'model-management' ? message('problems.action.modelManagement')
    : action === 'model-storage' ? message('problems.action.modelStorage')
    : action === 'show-log' ? message('problemBox.showLog')
    : action === 'dismiss-run' ? message('problemBox.dismiss')
    : action === 'clear-unused-slots' ? message('node.clearUnusedSlots')
    : message('problems.action.locateAsset')
  const actionIcon = (action: ProblemBoxAction): LucideIcon => action === 'set-secret' || action === 'replace-secret' ? KeyRound
    : action === 'trust-machine' ? ShieldCheck
    : action === 'edit-field' ? Pencil
    : action === 'repeat-items' ? Repeat
    : action === 'use-one-item' ? ListFilter
    : action === 'put-in-list' ? List
    : action === 'review-model' ? Download
    : action === 'model-management' || action === 'model-storage' ? FolderOpen
    : action === 'show-log' ? ScrollText
    : action === 'dismiss-run' ? X
    : FileSearch
  const sentence = (line: ProblemBoxLine) => line.problem === undefined ? undefined : problemBoxSentence(line.problem.diagnostic)
  return lines.map((line) => ({
    key: line.key,
    kind: line.kind,
    ...(line.row === undefined ? {} : { row: line.row }),
    ...(line.rowName === undefined || sentence(line) !== undefined ? {} : { rowName: line.rowName }),
    message: (line.fix === undefined ? undefined : problemFixMessage(line.fix)) ?? (line.listNames !== undefined && sentence(line) !== undefined
      ? names(sentence(line)!, { input: messageName('input', line.listNames.input),
        sender: messageName('node', line.listNames.senderIsInputs ? message('problemBox.inputs') : line.listNames.sender) })
      : line.rowName !== undefined && sentence(line) !== undefined ? names(sentence(line)!, { input: line.rowName })
      : line.problem?.diagnostic.code === 'compile.input.missing' && line.rowName !== undefined
      && line.problem.diagnostic.hiddenRequiredField !== undefined
      ? message('problemBox.requiredHidden')
      : line.rowName !== undefined && line.problem?.diagnostic.code === 'node.rule.failed' &&
        line.message === message('problemBox.indexOutsideListFull')
      ? message('problemBox.indexOutsideList')
      : line.message),
    ...(line.problem?.diagnostic.accessibleDescription === undefined ? {} : { accessibleDescription: line.problem.diagnostic.accessibleDescription }),
    actions: line.fix === undefined
      ? line.actions.map((action) => action === 'remove-wires'
        ? { id: action, label: message(line.wireCount === 1 ? 'problems.action.removeWire' : 'problems.action.removeWires', { count: line.wireCount ?? 1 }), icon: Unplug }
        : { id: action, label: actionLabel(action), icon: actionIcon(action) })
      : [{
        id: line.fix.state === 'stale' ? 'check-problem-fix' : 'apply-problem-fix',
        label: problemFixLabel(line.fix, message),
        icon: problemFixIcon(line.fix),
        labels: problemFixLabels(line.fix, message),
        description: problemFixDescription(line.fix),
        intent: line.fix.offered.kind === 'import-join' && line.fix.state === 'offered' ? 'remove' as const : undefined,
        disabled: line.fix.state === 'storing',
      }],
  }))
}

export function NodeProblemBox(props: {
  readonly x: number
  readonly y: number
  readonly maxWidth: number
  readonly minWidth: number
  readonly nodeId: string
  readonly nodeTitle: string
  readonly lines: readonly ProblemBoxLine[]
  readonly lastRun?: boolean
  /** The line whose row the pointer is on, or that Show on canvas picked. */
  readonly highlighted?: string | undefined
  readonly onPointLine: (line: ProblemBoxLine | undefined) => void
  readonly onAction: (line: ProblemBoxLine, action: ProblemBoxAction) => void
  readonly ref?: (element: HTMLDivElement) => void
}) {
  const message = useAppMessage()
  const names = useAppNames()
  const viewLines = () => problemBoxViewLines(props.lines, message, names)
  const lineOf = (view: ProblemBoxViewLine | undefined): ProblemBoxLine | undefined =>
    view === undefined ? undefined : props.lines.find((line) => line.key === view.key)
  return (
    <ProblemBox
      nodeId={props.nodeId}
      label={message('problemBox.label', { node: props.nodeTitle })}
      lines={viewLines()}
      {...(props.lastRun ? { notice: message('problems.lastRun.changedSince') } : {})}
      {...(props.highlighted === undefined ? {} : { highlighted: props.highlighted })}
      x={props.x}
      y={props.y}
      maxWidth={props.maxWidth}
      minWidth={props.minWidth}
      onPointLine={(view) => props.onPointLine(lineOf(view))}
      onAction={(view, action) => {
        const line = lineOf(view)
        if (line !== undefined) props.onAction(line, action as ProblemBoxAction)
      }}
      {...(props.ref === undefined ? {} : { ref: props.ref })}
    />
  )
}
