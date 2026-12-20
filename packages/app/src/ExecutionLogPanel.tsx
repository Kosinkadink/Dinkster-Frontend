/**
 * Execution log panel: the per-run structured log feed (Dinkster node_event/log
 * records plus the run's error diagnostics), separate from the app Activity
 * panel. Error rows are a VIEW over ExecutionState.errors - the same job
 * error report that drives node error badges - never a second error channel
 * (Dinkster issue #368).
 */
import { createEffect, createMemo, createSignal, For, Index, Show, type JSX } from 'solid-js'
import ArrowDownToLine from 'lucide-solid/icons/arrow-down-to-line'
import FolderOpen from 'lucide-solid/icons/folder-open'
import LocateFixed from 'lucide-solid/icons/locate-fixed'
import { activeLocale, formatDate, formatNumber, type RuntimeErrorDetail } from '@dinkster/core'
import type { ExecutionLogEntry, ExecutionState } from '@dinkster/client'
import { VirtualSpacer, createVirtualWindow, ProductButton as SharedProductButton, ProductLogRow, ProductProgress, ProductScrollbar } from '@dinkster/ui'
import { createLogTail, LogCopyButton, LogTimestamp } from './ActivityLog.js'
import { executionMessages } from './execution-log.js'
import { useAppMessage } from './locale.js'
import { useSignal } from './solid-adapter.js'
import { ProductButton } from './ProductControls.js'
import { ProductSelect, type ProductSelectOption } from './ProductSelect.js'
import { ProductEmptyState } from './ProductSurfaces.js'
import { RuntimeErrorHints } from './RuntimeErrorHints.js'
import { createLogHistory, type LogHistorySource } from './log-history.js'

export type ExecutionLogRowLevel = 'info' | 'warning' | 'error'

const formatSeconds = (seconds: number) => formatNumber(seconds, {
  style: 'unit', unit: 'second', unitDisplay: 'narrow', maximumFractionDigits: 0,
})

/** One display row: a log record or a diagnostic projected into the feed. */
export interface ExecutionLogRow {
  readonly level: ExecutionLogRowLevel
  readonly message: string
  readonly timestamp: number
  readonly startedAt?: number
  readonly order?: number
  readonly runtimeNodeId?: string
  readonly origin?: ExecutionLogEntry['origin']
  readonly rewriteId?: string
  /** 'log' = wire log record; 'diagnostic' = run error report entry. */
  readonly source: 'log' | 'diagnostic' | 'progress'
  readonly runtime?: RuntimeErrorDetail
  readonly progress?: {
    readonly step?: number
    readonly total?: number
    readonly text?: string
    readonly seconds: number
    readonly rate?: number
    readonly state: 'running' | 'completed' | 'stopped'
  }
}

/**
 * Project one execution's feed: its log buffer merged chronologically with
 * its error diagnostics. Diagnostics carry no own timestamp; they are
 * recorded when the run ends, so endedAt orders them truthfully.
 */
export function executionLogRows(execution: ExecutionState): readonly ExecutionLogRow[] {
  const messages = executionMessages(execution)
  const logs: ExecutionLogRow[] = messages.logs.filter((entry) =>
    !entry.runtimeNodeId || messages.live.get(entry.runtimeNodeId)?.seq !== entry.seq).map((entry) => ({
    level: entry.level,
    message: entry.message,
    timestamp: entry.updatedAt ?? entry.timestamp,
    startedAt: entry.timestamp,
    order: entry.seq,
    ...(entry.runtimeNodeId !== undefined ? { runtimeNodeId: entry.runtimeNodeId } : {}),
    ...(entry.origin !== undefined ? { origin: entry.origin } : {}),
    ...(entry.rewriteId !== undefined && !entry.operation ? { rewriteId: entry.rewriteId } : {}),
    source: 'log' as const,
  }))
  const diagnostics: ExecutionLogRow[] = execution.errors.map((diagnostic) => {
    const runtimeId = diagnostic.data?.['runtimeId']
    const detail = diagnostic.data?.['detail']
    return {
      level: diagnostic.severity,
      message: diagnostic.code === 'history.failed' && typeof detail === 'string' ? detail : diagnostic.message,
      timestamp: execution.endedAt ?? execution.queuedAt,
      ...(typeof runtimeId === 'string' ? { runtimeNodeId: runtimeId } : {}),
      source: 'diagnostic' as const,
      ...(diagnostic.runtime === undefined ? {} : { runtime: diagnostic.runtime }),
    }
  })
  const progress: ExecutionLogRow[] = [...messages.progress].map(([id, report]) => {
    const operation = messages.live.get(id)
    const nodeState = execution.nodes[id]?.state
    const state = nodeState === 'done' || nodeState === 'cached' || execution.status === 'completed' ? 'completed'
      : report.endedAt !== undefined || execution.endedAt !== undefined ? 'stopped' : 'running'
    const start = operation?.receivedAt ?? report.startedAt
    const seconds = Math.max(0, ((report.endedAt ?? execution.endedAt ?? report.updatedAt) - start) / 1000)
    const elapsed = (report.updatedAt - start) / 1000
    const steps = (report.step ?? 0) - (operation ? 0 : report.initialStep ?? 0)
    return {
      source: 'progress', level: 'info', message: '', runtimeNodeId: id,
      timestamp: report.endedAt ?? execution.endedAt ?? operation?.timestamp ?? report.startedAt,
      startedAt: operation?.timestamp ?? report.startedAt,
      order: operation?.seq ?? (report.afterLogSeq ?? -1) + 0.5,
      progress: { ...report, seconds, ...(elapsed > 0 && steps > 0 ? { rate: steps / elapsed } : {}), state },
    }
  })
  // Update the displayed clock without moving an operation past intervening messages.
  return [...logs, ...progress, ...diagnostics].sort((a, b) =>
    (a.startedAt ?? a.timestamp) - (b.startedAt ?? b.timestamp) || (a.order ?? Infinity) - (b.order ?? Infinity))
}

export interface ExecutionLogPanelProps {
  readonly scopeControl?: () => JSX.Element
  readonly historySource?: () => LogHistorySource | undefined
  /** Selectable runs for the active workflow, as the queue rail lists them. */
  readonly executions: () => readonly ExecutionState[]
  /** The run the active tab currently shows; the default selection follows it. */
  readonly active: () => ExecutionState | undefined
  /** Display title for a runtime node id. */
  readonly nodeTitle: (execution: ExecutionState, runtimeNodeId: string) => string
  /** Focus/center the node on canvas. */
  readonly onFocusNode?: (execution: ExecutionState, runtimeNodeId: string) => void
  readonly canFocusNode?: (execution: ExecutionState, runtimeNodeId: string) => boolean
  readonly onShowProjects?: () => void
  /**
   * External ask to show one scene node's rows, as the set of runtime ids
   * attributed to it; the token distinguishes repeats.
   */
  readonly filterRequest?: () => { readonly runtimeNodeIds: readonly string[]; readonly token: number } | undefined
  /** Acknowledge an applied filter request so it is never replayed. */
  readonly onFilterApplied?: (token: number) => void
}

const LEVELS = ['all', 'warning', 'error'] as const

export function ExecutionLogPanel(props: ExecutionLogPanelProps) {
  const message = useAppMessage()
  const locale = useSignal(activeLocale)
  // An empty key follows the newest run; a key pins one specific run.
  const [selectedKey, setSelectedKey] = createSignal('')
  const activeKey = createMemo(() => props.active()?.key)
  const [levelFilter, setLevelFilter] = createSignal<(typeof LEVELS)[number]>('all')
  // '' = all nodes; a runtime node id filters to that node's rows.
  const [nodeFilter, setNodeFilter] = createSignal('')
  // Badge-driven grouped filter: one scene node's runtime occurrences. Any
  // manual node selection clears it.
  const [groupFilter, setGroupFilter] = createSignal<ReadonlySet<string> | undefined>(undefined)
  createEffect(() => {
    activeKey()
    setSelectedKey('')
    setNodeFilter('')
    setGroupFilter(undefined)
  })

  const history = createLogHistory(() => props.historySource?.(), () => props.executions())
  const executions = createMemo(() => [...history.executions()].sort((a, b) => b.queuedAt - a.queuedAt))
  const selected = createMemo(() => executions().find((entry) => entry.key === selectedKey()) ?? executions()[0])
  const journal = history.journalFor(selected)
  const execution = createMemo(() => {
    const entry = selected()
    const replay = journal()?.value()
    return entry && replay ? { ...entry, logs: replay.logs, logsDropped: replay.logsDropped } : entry
  })
  const emptyTitle = (fallback: string) => {
    const page = selected() ? journal() : history.page()
    return message(page?.pending() ? 'collection.state.loading' : page?.error() ? 'executionLog.historyError' : fallback)
  }

  const rows = createMemo((): readonly ExecutionLogRow[] => {
    const entry = execution()
    return entry === undefined ? [] : executionLogRows(entry)
  })

  const nodeIds = createMemo((): readonly string[] => {
    const seen = new Set<string>()
    for (const row of rows()) if (row.runtimeNodeId !== undefined) seen.add(row.runtimeNodeId)
    return [...seen]
  })

  const visibleRows = createMemo((): readonly ExecutionLogRow[] => {
    const level = levelFilter()
    const group = groupFilter()
    const node = nodeFilter()
    return rows().filter((row) =>
      (level === 'all' || level === row.level) && (group !== undefined
        ? row.runtimeNodeId !== undefined && group.has(row.runtimeNodeId)
        : node === '' || row.runtimeNodeId === node))
  })

  // Tail follow: pinned to the newest row unless the user scrolls up.
  let list: HTMLDivElement | undefined
  const [listEl, setListEl] = createSignal<HTMLDivElement>()
  const logWindow = createVirtualWindow({
    count: () => visibleRows().length,
    scrollElement: listEl,
    rowHeight: 28,
    overscanRows: 12,
    threshold: 120,
  })
  const { followsTail, updateTailPreference, jumpToTail } = createLogTail(() => list, () => visibleRows().length)

  // A pinned run that disappears (cleared history) falls back to following.
  createEffect(() => {
    const key = selectedKey()
    if (key !== '' && !executions().some((entry) => entry.key === key)) setSelectedKey('')
  })

  // A badge's "Open in Execution log" targets the active run's node rows.
  // A single-occurrence node lands in the ordinary node select; several
  // occurrences become the grouped filter.
  let appliedFilterToken: number | undefined
  createEffect(() => {
    const request = props.filterRequest?.()
    if (request === undefined || request.token === appliedFilterToken) return
    appliedFilterToken = request.token
    setSelectedKey(props.active()?.key ?? '')
    if (request.runtimeNodeIds.length === 1) {
      setGroupFilter(undefined)
      setNodeFilter(request.runtimeNodeIds[0]!)
    } else {
      setNodeFilter('')
      setGroupFilter(new Set(request.runtimeNodeIds))
    }
    props.onFilterApplied?.(request.token)
  })

  const runLabel = (entry: ExecutionState): string => message('executionLog.run.label', {
    prompt: entry.workflowName ?? message('executionLog.field.run'),
    time: (locale(), formatDate(entry.startedAt ?? entry.queuedAt, { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })),
    status: message(`executionLog.status.${entry.status}`),
  })

  const runOptions = (): readonly ProductSelectOption<string>[] =>
    executions().map((entry) => ({ id: entry.key, label: runLabel(entry), value: entry.key }))

  const nodeOptions = (): readonly ProductSelectOption<string>[] => [
    ...(groupFilter() === undefined ? [] : [{ id: '__focused_group__', label: message('executionLog.option.focusedNode', { count: groupFilter()!.size }), value: '__focused_group__' }]),
    ...(groupFilter() === undefined && nodeFilter() !== '' && !nodeIds().includes(nodeFilter())
      ? [{ id: nodeFilter(), label: message('executionLog.field.node'), value: nodeFilter() }]
      : []),
    { id: '', label: message('executionLog.option.allNodes'), value: '' },
    ...nodeIds().map((id) => ({ id, label: execution() === undefined ? message('executionLog.field.node') : nodeTitle(execution()!, id), value: id })),
  ]

  const nodeTitle = (entry: ExecutionState, id: string): string => {
    const title = props.nodeTitle(entry, id)
    return title === id ? message('executionLog.field.node') : title
  }

  const nodeButton = (row: ExecutionLogRow) => {
    const entry = execution()
    if (row.runtimeNodeId === undefined || entry === undefined) return <span class="execution-log-node-empty">{message('executionLog.field.run')}</span>
    const id = row.runtimeNodeId
    if (props.onFocusNode === undefined || props.canFocusNode?.(entry, id) === false) return <span>{nodeTitle(entry, id)}</span>
    return (
      <SharedProductButton
        density="panel"
        icon={LocateFixed}
        data-testid="execution-log-node"
        data-tooltip-label={message('executionLog.title.showNode', { id: nodeTitle(entry, id) })}
        onClick={() => props.onFocusNode?.(entry, id)}
      >
        {nodeTitle(entry, id)}
      </SharedProductButton>
    )
  }

  return (
    <section class="execution-log" data-testid="execution-log-panel" aria-label={message('executionLog.aria.contents')}>
      <div class="execution-log-controls">
        {props.scopeControl?.()}
        <Show when={execution() !== undefined}>
        <label class="execution-log-run">
          <ProductSelect testId="execution-log-run-select" ariaLabel={message('executionLog.field.run')} selectedId={execution()?.key ?? ''} options={runOptions()} onSelect={(option) => setSelectedKey(option.value)}
            selectedLabel={<Show when={execution()}>{(entry) =>
              <span class="execution-log-run-label"><span class="execution-log-run-name" data-tooltip-label={entry().workflowName ?? message('executionLog.field.run')} data-tooltip-visible-label>{entry().workflowName ?? message('executionLog.field.run')}</span><span>{message('executionLog.run.suffix', {
                time: (locale(), formatDate(entry().startedAt ?? entry().queuedAt, { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })),
                status: message(`executionLog.status.${entry().status}`),
              })}</span></span>
            }</Show>}
          />
        </label>
        <label>
          <ProductSelect
            testId="execution-log-node-select"
            ariaLabel={message('executionLog.field.node')}
            selectedId={groupFilter() === undefined ? nodeFilter() : '__focused_group__'}
            options={nodeOptions()}
            onSelect={(option) => {
              if (option.value === '__focused_group__') return
              setGroupFilter(undefined)
              setNodeFilter(option.value)
            }}
          />
        </label>
        <div class="execution-log-levels" role="group" aria-label={message('executionLog.aria.levelFilters')}>
          <For each={LEVELS}>
            {(level) => (
              <ProductButton
                type="button"
                variant="ghost"
                size="compact"
                class="execution-log-level-toggle"
                data-level={level}
                data-testid={`execution-log-level-${level}`}
                aria-pressed={levelFilter() === level}
                onClick={() => setLevelFilter(level)}
              >
                {message(`executionLog.filter.${level}`)}
                <Show when={level !== 'all'}><span>{rows().filter((row) => row.level === level && (groupFilter() !== undefined ? row.runtimeNodeId !== undefined && groupFilter()!.has(row.runtimeNodeId) : nodeFilter() === '' || nodeFilter() === row.runtimeNodeId)).length}</span></Show>
              </ProductButton>
            )}
          </For>
        </div>
        </Show>
        <Show when={visibleRows().length > 0}><LogCopyButton list={() => list} /></Show>
      </div>
      <div
        class="execution-log-list dinkster-log-feed"
        data-testid="execution-log-list"
        ref={(el) => {
          list = el
          setListEl(el)
        }}
        role="log"
        aria-label={message('executionLog.aria.records')}
        aria-live="polite"
        aria-relevant="additions"
        tabindex="0"
        onScroll={updateTailPreference}
      >
        <Show
          when={execution() !== undefined}
          fallback={<ProductEmptyState class="execution-log-empty" testId="execution-log-empty" title={emptyTitle('executionLog.empty.noExecution')} />}
        >
          <Show when={(execution()?.logsDropped ?? 0) > 0}>
            <p class="execution-log-truncated" data-testid="execution-log-truncated" role="status">
              {message('executionLog.notice.discarded', { count: execution()!.logsDropped })}
            </p>
          </Show>
          <Show
            when={visibleRows().length > 0}
            fallback={<ProductEmptyState class="execution-log-empty" testId="execution-log-empty" title={emptyTitle('executionLog.empty.noRecords')} />}
          >
            <Show when={logWindow().active}>
              <VirtualSpacer space={logWindow().topSpace} />
            </Show>
            <Index each={visibleRows().slice(logWindow().start, logWindow().end)}>
              {(row) => (
                <ProductLogRow
                  testId="execution-log-row"
                  dataAttributes={{ 'data-level': row().level, 'data-source': row().source, 'data-origin': row().origin }}
                  time={<LogTimestamp timestamp={row().timestamp} />}
                  source={nodeButton(row())}
                  severity={row().level === 'info' ? undefined : { level: row().level as 'warning' | 'error', label: message(`executionLog.level.${row().level}`) }}
                  detail={row().runtime === undefined ? undefined : <Show when={row().runtime}>{(runtime) => <>
                    <Show when={runtime().hints?.length}><RuntimeErrorHints hints={runtime().hints!} /></Show>
                    <pre class="traceback">{runtime().traceback.join('\n')}</pre>
                    <ProductScrollbar />
                    <Show when={runtime().currentInputs}><pre class="traceback">{JSON.stringify(runtime().currentInputs, null, 2)}</pre><ProductScrollbar /></Show>
                  </>}</Show>}
                >
                  <Show when={row().progress} fallback={<>
                    <span classList={{ 'execution-log-console': row().rewriteId !== undefined }}>{row().message}</span>
                    <Show when={row().runtime?.exceptionType === 'project-environment' && props.onShowProjects}>
                      {' '}<SharedProductButton intent="neutral" icon={FolderOpen} onClick={() => props.onShowProjects?.()}>
                        {message('shell.panel.projects.title')}
                      </SharedProductButton>
                    </Show>
                  </>}>{(progress) => {
                    const count = (lowercase = false) => progress().total !== undefined && progress().total! > 0
                      ? message(lowercase ? 'executionLog.progress.phaseCount' : 'executionLog.progress.count', { step: progress().step ?? 0, total: progress().total! })
                      : message(lowercase ? 'executionLog.progress.phaseStep' : 'executionLog.progress.step', { step: progress().step ?? 0 })
                    const text = () => progress().state === 'running'
                      ? progress().text && !(progress().total! > 0) ? progress().text : count(Boolean(progress().text))
                      : progress().state === 'stopped' ? message('executionLog.progress.stopped', { count: count(true) })
                        : message('executionLog.progress.completed', { count: progress().step ?? 0, seconds: formatSeconds(progress().seconds) })
                    const remaining = () => {
                      const { step, total, rate } = progress()
                      if (step === undefined || total === undefined || !rate || total <= step) return
                      const seconds = (total - step) / rate
                      if (Number.isFinite(seconds) && seconds > 0) return Math.max(1, Math.round(seconds))
                    }
                    return <>
                      <Show when={progress().text && progress().state === 'running' && (progress().total ?? 0) > 0}>{progress().text}, </Show>{text()}
                      <Show when={progress().state === 'running'}>
                        <span class="execution-log-pace">
                          <Show when={progress().rate}>{(rate) => <>{message(rate() >= 1 ? 'executionLog.progress.fast' : 'executionLog.progress.slow', { rate: formatNumber(rate() >= 1 ? rate() : 1 / rate(), { minimumFractionDigits: 1, maximumFractionDigits: 1 }) })}, </>}</Show>
                          {message('executionLog.progress.elapsed', { seconds: formatSeconds(progress().seconds) })}
                          <Show when={remaining()}>{(seconds) => <>, {message('executionLog.progress.remaining', { seconds: formatSeconds(seconds()) })}</>}</Show>
                        </span>
                        <Show when={progress().total !== undefined && progress().total! > 0}>
                          <ProductProgress label={count()} value={Math.max(0, Math.min(1, (progress().step ?? 0) / progress().total!))} />
                        </Show>
                      </Show>
                    </>
                  }}</Show>
                </ProductLogRow>
              )}
            </Index>
            <Show when={logWindow().active}>
              <VirtualSpacer space={logWindow().bottomSpace} />
            </Show>
          </Show>
        </Show>
      </div>
      <ProductScrollbar />
      <Show when={!followsTail() && visibleRows().length > 0}>
        <ProductButton
          icon={ArrowDownToLine}
          type="button"
          variant="secondary"
          size="compact"
          class="execution-log-resume"
          data-testid="execution-log-resume"
          onClick={jumpToTail}
        >
          {message('executionLog.action.jumpLatest')}
        </ProductButton>
      </Show>
    </section>
  )
}
