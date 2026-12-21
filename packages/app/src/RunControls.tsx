import { For, Show, createSignal, onCleanup, type JSX } from 'solid-js'
import { Portal } from 'solid-js/web'
import type { ExecutionState } from '@dinkster/client'
import { executionKey, formatNumber, formatRelativeTime, t } from '@dinkster/core'
import { createMessageLayout, ProductCancelButton, ProductCopyButton, ProductMenu, ProductProgress, ProductRunActivity } from '@dinkster/ui'
import Ellipsis from 'lucide-solid/icons/ellipsis'
import LoaderCircle from 'lucide-solid/icons/loader-circle'
import Clock from 'lucide-solid/icons/clock'
import CircleAlert from 'lucide-solid/icons/circle-alert'
import Pin from 'lucide-solid/icons/pin'
import Play from 'lucide-solid/icons/play'
import Workflow from 'lucide-solid/icons/workflow'
import { executionActivity } from './execution-activity.js'
import { ExecutionOpenButton, executionProgress, executionStatusLabel, type ExecutionProgress } from './ExecutionActivityCard.js'
import { Icon } from './Icon.js'
import { useAppMessage } from './locale.js'
import { ProductButton } from './ProductControls.js'
import type { PanelDescriptor } from './panels.js'

/** Names a node of a run by its runtime id, as the canvas does. */
export type RunNodeTitle = (entry: ExecutionState, runtimeId: string) => string

export const runIsPending = (entry: ExecutionState): boolean =>
  entry.status === 'running' || entry.status === 'queued'

/**
 * Where a queued job stands among the jobs waiting on its engine, counted
 * from 0 in submission order; undefined for a job that is not waiting.
 */
export function placeInLine(entry: ExecutionState, all: Iterable<ExecutionState>): number | undefined {
  if (entry.status !== 'queued') return undefined
  const waiting = [...all]
    .filter((other) => other.status === 'queued' && other.ref.connection === entry.ref.connection)
    .sort((a, b) => a.queuedAt - b.queuedAt)
  const index = waiting.findIndex((other) => other.key === entry.key)
  return index < 0 ? undefined : index
}

/** How long ago a run ended, in the largest whole unit: "2 minutes ago". */
export function runAge(endedAt: number, now: number): string {
  const seconds = Math.max(0, Math.round((now - endedAt) / 1000))
  // Under a minute reads "just now": the lists tick every half minute, so counting seconds would show stale, differing ages.
  if (seconds < 60) return t('runs.row.justNow')
  const minutes = Math.floor(seconds / 60)
  if (minutes < 60) return formatRelativeTime(-minutes, 'minute')
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return formatRelativeTime(-hours, 'hour')
  return formatRelativeTime(-Math.floor(hours / 24), 'day')
}

/** How long a run took, to the second: "12s", "3m 4s", "1h 2m". */
export function tookText(totalSeconds: number): string {
  const seconds = Math.max(0, Math.round(totalSeconds))
  const unit = (value: number, name: 'hour' | 'minute' | 'second') => formatNumber(value, { style: 'unit', unit: name, unitDisplay: 'narrow' })
  if (seconds < 60) return unit(seconds, 'second')
  const minutes = Math.floor(seconds / 60)
  if (minutes < 60) return `${unit(minutes, 'minute')} ${unit(seconds % 60, 'second')}`
  return `${unit(Math.floor(minutes / 60), 'hour')} ${unit(minutes % 60, 'minute')}`
}

/** A clock for the ages in a list of finished runs, read again every half minute. */
export function useNow(): () => number {
  const [now, setNow] = createSignal(Date.now())
  const timer = setInterval(() => setNow(Date.now()), 30_000)
  onCleanup(() => clearInterval(timer))
  return now
}

/** A native summary toggle beside, rather than around, independent run actions. */
export function RunSummary(props: {
  readonly name: string
  readonly selected: boolean
  readonly onSelect?: (() => void) | undefined
  readonly children: JSX.Element
}) {
  return <div class="run-row-summary">
    <Show when={props.onSelect}>{(select) =>
      <ProductButton type="button" variant="ghost" class="run-row-toggle"
        aria-label={props.name} aria-expanded={props.selected}
        onClick={() => select()()} />
    }</Show>
    {props.children}
  </div>
}

/**
 * One run as one line: ring or clock (or the thumbnail of a finished run),
 * name, percent or place in line, the snowflake, and the slim X while the job
 * can still be cancelled. A running row adds a quiet second line with the node
 * at work and a 2 px bar; a finished row says how it ended and when.
 */
export function RunRow(props: {
  readonly entry: ExecutionState
  readonly name: string
  /** The workflow's name, which the snowflake's label and the X's tooltip carry. */
  readonly workflow: string
  /** A finished row's second line leads with how it ended unless the name already says so. */
  readonly statusInNote: boolean
  readonly all: readonly ExecutionState[]
  readonly cancelling: boolean
  readonly onCancel: () => void
  readonly onOpen: () => void
  readonly testId: string
  readonly unconfirmed?: boolean | undefined
  readonly nodeTitle?: RunNodeTitle | undefined
  readonly thumbnail?: JSX.Element
  readonly selected?: boolean | undefined
  readonly onSelect?: (() => void) | undefined
  /** Shown under the line, such as the outputs of the chosen run. */
  readonly children?: JSX.Element
  /** At the line's end, after the snowflake, such as a chosen run's menu. */
  readonly lineEnd?: JSX.Element
}) {
  const message = useAppMessage()
  const now = useNow()
  const status = () => props.entry.status === 'queued' && props.unconfirmed ? message('runs.status.unconfirmed') : executionStatusLabel(props.entry.status)
  const progress = () => props.entry.status === 'running' ? executionProgress(props.entry) : undefined
  const detail = (): string | undefined => {
    if (props.entry.status === 'queued' && props.unconfirmed) return status()
    const current = progress()
    if (current !== undefined) return `${Math.round(current.value * 100)}%`
    const index = placeInLine(props.entry, props.all)
    if (index === undefined) return undefined
    return index === 0 ? message('runs.row.next') : message('runs.row.inLine', { place: index + 1 })
  }
  const step = (): string | undefined => {
    const running = Object.entries(props.entry.nodes).find(([, node]) => node.state === 'running')
    if (running === undefined) return undefined
    const [runtimeId, node] = running
    const title = props.nodeTitle?.(props.entry, runtimeId) ?? runtimeId
    return node.max !== undefined && node.value !== undefined
      ? message('runs.row.step', { node: title, step: Math.round(node.value * node.max), total: node.max })
      : title
  }
  const ended = () => props.entry.endedAt ?? props.entry.startedAt ?? props.entry.queuedAt
  return (
    <article
      class="run-row dinkster-list-row"
      role="listitem"
      data-testid={props.testId}
      data-status={props.entry.status}
      data-selected={props.selected === true ? 'true' : undefined}
      aria-current={props.selected === true ? 'true' : undefined}
    >
      <RunSummary name={props.name} selected={props.selected === true} onSelect={props.onSelect}>
      <div class="run-row-line">
        <Show when={runIsPending(props.entry)} fallback={
          <span class="run-row-thumbnail">{props.thumbnail}</span>
        }>
          <span class="run-row-mark" data-status={props.entry.status}>
            <Icon icon={props.entry.status === 'running' ? LoaderCircle : Clock} />
            <Show when={props.statusInNote}><span class="execution-status dinkster-visually-hidden">{status()}</span></Show>
          </span>
        </Show>
        <span class="run-row-text">
          <span class="run-row-name">{props.name}</span>
          <Show when={props.entry.status === 'running' ? step() : undefined}>
            {(note) => <span class="run-row-note">{note()}</span>}
          </Show>
          <Show when={!runIsPending(props.entry)}>
            <span class="run-row-note">
              <Show when={props.statusInNote} fallback={runAge(ended(), now())}>
                <span class="execution-status">{status()}</span>, {runAge(ended(), now())}
              </Show>
            </span>
          </Show>
        </span>
        <Show when={detail()}>{(text) => <span class="run-row-detail">{text()}</span>}</Show>
        <ExecutionOpenButton entry={props.entry} title={props.workflow} onOpen={props.onOpen} />
        {props.lineEnd}
        <Show when={runIsPending(props.entry)}>
          <ProductCancelButton
            label={message('runs.cancel.named', { name: props.workflow })}
            data-testid="cancel-execution"
            pending={props.cancelling}
            onClick={() => props.onCancel()}
          />
        </Show>
      </div>
      <Show when={progress()}>
        {(current) => (
          <RunProgress class="run-row-bar" progress={current()} label={message('runs.row.progress', { name: props.workflow })}
            nodeLabel={message('runs.row.progress', { name: step() ?? props.workflow })} />
        )}
      </Show>
      </RunSummary>
      {props.children}
    </article>
  )
}

/**
 * A run's progress as one 4 px bar of two 2 px lines: the whole workflow above,
 * and below it the running node's own progress, empty while that node reports none.
 */
export function RunProgress(props: {
  readonly progress: ExecutionProgress
  readonly label: string
  readonly nodeLabel: string
  readonly class: string
  readonly testId?: string | undefined
}) {
  const message = useAppMessage()
  return (
    <div class={`run-progress ${props.class}`}>
      <ProductProgress data-testid={props.testId} value={props.progress.value}
        label={props.label}
        aria-valuetext={message('runs.progress.nodesText', {
          percent: Math.round(props.progress.value * 100), done: props.progress.finished, total: props.progress.total,
        })} />
      <ProductProgress data-part="node" data-testid={props.testId === undefined ? undefined : `${props.testId}-node`}
        value={props.progress.node ?? 0} label={props.nodeLabel}
        aria-hidden={props.progress.node === undefined ? 'true' : undefined} />
    </div>
  )
}

/** A titled group of run rows: "Running (1)", "Queued (2)", "Finished". */
export function RunSection(props: { readonly title: string; readonly testId?: string; readonly children: JSX.Element }) {
  return (
    <section class="run-section" data-testid={props.testId} aria-label={props.title}>
      <h3 class="run-section-title">{props.title}</h3>
      <div class="run-rows dinkster-list-rows" role="list" aria-label={props.title}>{props.children}</div>
    </section>
  )
}

/**
 * The top bar's run activity: the ring and its count, the clock and its
 * count, and the slim X. The X cancels the one running job; with more than
 * one running it opens the list instead. Absent while nothing runs.
 */
export function RunActivityControl(props: {
  readonly executions: readonly ExecutionState[]
  readonly title: (entry: ExecutionState) => string
  readonly cancelling: ReadonlySet<string>
  readonly onCancel: (entry: ExecutionState) => void
  readonly onOpenList: () => void
}) {
  const message = useAppMessage()
  const activity = () => executionActivity(props.executions)
  const running = () => props.executions.filter((entry) => entry.status === 'running')
  const only = () => running().length === 1 ? running()[0] : undefined
  return (
    <Show when={activity().running > 0 || activity().waiting > 0}>
      <span class="run-activity-control" data-testid="run-activity-control">
        <ProductRunActivity {...activity()} label={message('runs.activity', activity())} />
        <Show when={only()} fallback={<Show when={activity().running > 0}>
          <ProductCancelButton label={message('runs.cancel.list')} data-testid="cancel-execution" onClick={() => props.onOpenList()} />
        </Show>}>
          {(entry) => (
            <ProductCancelButton
              label={message('runs.cancel.named', { name: props.title(entry()) })}
              data-testid="cancel-execution"
              pending={props.cancelling.has(executionKey(entry().ref))}
              onClick={() => props.onCancel(entry())}
            />
          )}
        </Show>
      </span>
    </Show>
  )
}

/** One plain line of a chosen run's details: "Took", "12 s". */
export interface ChosenRunFact {
  readonly label: string
  readonly text: string
}

export function RunDetails(props: {
  readonly facts: readonly ChosenRunFact[]
  readonly pinned?: boolean | undefined
  readonly onPin?: (() => void) | undefined
  readonly onCopyDetails?: (() => void | Promise<void>) | undefined
}) {
  const message = useAppMessage()
  return <div class="run-details" data-testid="run-details">
    <dl class="run-chosen-facts" data-testid="chosen-run-details">
      <For each={props.facts}>{(fact) => <div><dt>{fact.label}</dt><dd>{fact.text}</dd></div>}</For>
    </dl>
    <Show when={props.onCopyDetails || props.onPin}>
      <div class="run-details-actions">
        <Show when={props.onCopyDetails}>{(copy) => <ProductCopyButton data-density="panel" fill="outline" label={message('library.detail.copy')} copy={async () => { await copy()() }} />}</Show>
        <Show when={props.onPin}>{(pin) => <ProductButton data-toggle="" icon={Pin} size="compact" data-testid="execution-pin" aria-pressed={props.pinned === true} onClick={() => pin()()}>{message('runs.pin')}</ProductButton>}</Show>
      </div>
    </Show>
  </div>
}

/**
 * Under a chosen finished run's pictures: why it stopped when it was
 * interrupted or failed, then Run again and Open workflow. The record's
 * title-row menu holds Details, Copy details and Delete record. Details opens a few
 * plain lines; diagnostic values are copied from the menu, never shown in them.
 */
export function ChosenRun(props: {
  /** The workflow's name, which the menu's label carries. */
  readonly name: string
  /** Why an interrupted run stopped, in one line. */
  readonly reason?: string | undefined
  readonly facts: readonly ChosenRunFact[]
  readonly detailsOpen: boolean
  readonly onDetails: (open: boolean) => void
  readonly pinned?: boolean | undefined
  readonly onPin?: (() => void) | undefined
  readonly onRunAgain?: (() => void) | undefined
  readonly onOpenWorkflow?: (() => void) | undefined
  readonly onCopyDetails: () => void | Promise<void>
  readonly onDelete?: (() => void) | undefined
  /** The end of the record's title line, independent of message actions. */
  readonly menuMount?: HTMLElement | undefined
}) {
  const message = useAppMessage()
  const hasButtons = () => props.onRunAgain !== undefined || props.onOpenWorkflow !== undefined
  let element!: HTMLDivElement
  createMessageLayout(() => element)
  const menu = () => (
    <ProductMenu icon={Ellipsis} iconOnly label={message('runs.chosen.actions', { name: props.name })} items={[
      { label: message(props.detailsOpen ? 'runs.chosen.hideDetails' : 'runs.details'), onSelect: () => props.onDetails(!props.detailsOpen) },
      { label: message('library.detail.copy'), copy: true, onSelect: () => props.onCopyDetails() },
      ...(props.onDelete === undefined ? [] : [
        'separator' as const,
        { label: message('runs.chosen.delete'), intent: 'remove' as const, onSelect: () => props.onDelete?.() },
      ]),
    ]} />
  )
  return (
    <div ref={element} class="run-chosen" data-testid="chosen-run" onClick={(event) => event.stopPropagation()}>
      <Show when={props.reason}>{(reason) => <p class="run-chosen-reason" data-message-copy role="status"><Icon icon={CircleAlert} />{reason()}</p>}</Show>
      <Show when={props.menuMount === undefined || hasButtons()}><div class="run-chosen-actions" data-message-actions={props.reason && hasButtons() ? '' : undefined}>
        <Show when={props.onRunAgain}>{(runAgain) =>
          <ProductButton icon={Play} type="button" size="compact" data-testid="chosen-run-again" onClick={() => runAgain()()}>{message('runs.chosen.runAgain')}</ProductButton>
        }</Show>
        <Show when={props.onOpenWorkflow}>{(open) =>
          <ProductButton icon={Workflow} type="button" size="compact" data-testid="chosen-run-open" onClick={() => open()()}>{message('runs.chosen.openWorkflow')}</ProductButton>
        }</Show>
        <Show when={props.menuMount === undefined}><span class="run-chosen-menu">{menu()}</span></Show>
      </div></Show>
      <Show when={props.menuMount}>{(mount) => <Portal mount={mount()}>{menu()}</Portal>}</Show>
      <Show when={props.detailsOpen}>
        <RunDetails facts={props.facts} pinned={props.pinned} onPin={props.onPin} />
      </Show>
    </div>
  )
}

export function runsPanel(context: {
  message: (key: string) => string
  component: PanelDescriptor['component']
}): PanelDescriptor {
  return {
    id: 'runs',
    get title() { return context.message('shell.panel.runs.title') },
    placement: 'rail',
    allowedPlacements: ['dock', 'rail', 'bottom', 'floating', 'window'],
    order: 10,
    component: context.component,
  }
}
