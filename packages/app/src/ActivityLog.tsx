import { createEffect, createMemo, createSignal, For, onCleanup, onMount, Show, type JSX } from 'solid-js'
import { activeLocale, formatDate } from '@dinkster/core'
import { VirtualSpacer, copyText, createVirtualWindow, ProductCopyButton, ProductLogRow, ProductScrollbar } from '@dinkster/ui'
import { ArrowDownToLine, CircleX } from 'lucide-solid'
import type { AppLogEntry } from './app-state.js'
import { useAppMessage } from './locale.js'
import { useSignal } from './solid-adapter.js'
import { ProductEmptyState } from './ProductSurfaces.js'
import { ProductButton } from './ProductControls.js'

export interface ActivityLogProps {
  readonly entries: () => readonly AppLogEntry[]
  readonly dropped?: () => number
  readonly controls?: () => JSX.Element
  readonly onClear?: () => void
}

export function formatActivityTimestamp(timestamp: number): string {
  return formatDate(timestamp, { hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' })
}

export function LogTimestamp(props: { readonly timestamp: number }) {
  const locale = useSignal(activeLocale)
  const timestamp = () => { locale(); return formatActivityTimestamp(props.timestamp) }
  return (
    <time datetime={new Date(props.timestamp).toISOString()}>
      {timestamp()}
    </time>
  )
}

export function LogCopyButton(props: { readonly list: () => HTMLDivElement | undefined }) {
  const message = useAppMessage()
  const copy = () => {
    const lines = Array.from(props.list()?.querySelectorAll('.dinkster-log-row') ?? [], (row) => {
      const content = row.querySelector('.dinkster-log-message')!.cloneNode(true) as HTMLElement
      const severity = content.querySelector('.dinkster-log-severity')
      const level = severity?.textContent ?? message('executionLog.level.info')
      severity?.remove()
      return [row.querySelector('time')?.textContent, row.querySelector('.dinkster-log-source')?.textContent, level, content.textContent]
        .map((value) => (value ?? '').replace(/\r?\n/g, '\\n')).join(' | ')
    })
    return copyText(lines.join('\n'))
  }
  return <ProductCopyButton data-log-copy="" data-testid="log-copy" label={message('log.copy')}
    copy={copy} />
}

/** Preserve a reader's scroll position until they choose to follow the tail. */
export function createLogTail(element: () => HTMLDivElement | undefined, count: () => number) {
  const [followsTail, setFollowsTail] = createSignal(true)
  let lastScrollHeight = 0
  let lastClientHeight = 0
  const rememberGeometry = (): void => {
    const list = element()
    if (!list) return
    lastScrollHeight = list.scrollHeight
    lastClientHeight = list.clientHeight
  }
  const updateTailPreference = (): void => {
    const list = element()
    if (!list) return
    const geometryChanged = list.scrollHeight !== lastScrollHeight || list.clientHeight !== lastClientHeight
    if (!geometryChanged) setFollowsTail(list.scrollHeight - list.scrollTop - list.clientHeight <= 8)
    rememberGeometry()
  }
  const followTail = (): void => {
    const list = element()
    if (list && followsTail()) list.scrollTop = list.scrollHeight
    rememberGeometry()
  }
  const jumpToTail = (): void => {
    setFollowsTail(true)
    followTail()
  }
  onMount(() => {
    rememberGeometry()
    const observer = new ResizeObserver(() => queueMicrotask(followTail))
    const list = element()
    if (list) observer.observe(list)
    onCleanup(() => observer.disconnect())
  })
  createEffect(() => {
    const entryCount = count()
    queueMicrotask(() => {
      const list = element()
      if (!list) return
      if (entryCount === 0) {
        setFollowsTail(true)
        list.scrollTop = 0
      } else followTail()
    })
  })
  return { followsTail, updateTailPreference, jumpToTail }
}

export function ActivityLog(props: ActivityLogProps) {
  const message = useAppMessage()
  const locale = useSignal(activeLocale)
  const [level, setLevel] = createSignal('all')
  const entries = createMemo(() => props.entries().filter((entry) => level() === 'all' || entry.severity === level()))
  const dayKey = (timestamp: number) => new Date(timestamp).toDateString()
  const dayLabel = (timestamp: number) => {
    const today = new Date()
    const yesterday = new Date(today.getFullYear(), today.getMonth(), today.getDate() - 1)
    return dayKey(timestamp) === today.toDateString() ? message('activityLog.day.today')
      : dayKey(timestamp) === yesterday.toDateString() ? message('activityLog.day.yesterday')
        : (locale(), formatDate(timestamp, { dateStyle: 'medium' }))
  }
  let list: HTMLDivElement | undefined
  const [listEl, setListEl] = createSignal<HTMLDivElement>()
  const logWindow = createVirtualWindow({
    count: () => entries().length,
    scrollElement: listEl,
    rowHeight: 28,
    overscanRows: 12,
    threshold: 120,
  })
  const { followsTail, updateTailPreference, jumpToTail } = createLogTail(() => list, () => entries().length)

  return (
    <section class="activity-log" data-testid="logs-panel" aria-label={message('activityLog.aria.contents')}>
      <div class="execution-log-controls">
        {props.controls?.()}
        <div class="execution-log-levels" role="group" aria-label={message('executionLog.aria.levelFilters')}>
          <For each={['all', 'warn', 'error']}>{(filter) => <ProductButton variant="ghost" size="compact"
            class="execution-log-level-toggle" aria-pressed={level() === filter} onClick={() => setLevel(filter)}>
            {message(`executionLog.filter.${filter === 'warn' ? 'warning' : filter}`)}
            <Show when={filter !== 'all'}><span>{props.entries().filter((entry) => entry.severity === filter).length}</span></Show>
          </ProductButton>}</For>
        </div>
        <span class="execution-log-actions">
          <Show when={props.onClear}><ProductButton icon={CircleX} variant="ghost" size="compact" class="log-clear" data-testid="logs-clear" onClick={props.onClear}>
            {message('shell.action.clear')}
          </ProductButton></Show>
          <Show when={entries().length > 0}><LogCopyButton list={() => list} /></Show>
        </span>
      </div>
      <div
        class="activity-log-list dinkster-log-feed"
        data-testid="activity-log-list"
        ref={(el) => {
          list = el
          setListEl(el)
        }}
        role="log"
        aria-label={message('activityLog.aria.events')}
        aria-live="polite"
        aria-relevant="additions"
        tabindex="0"
        onScroll={updateTailPreference}
      >
        <Show when={(props.dropped?.() ?? 0) > 0}><p class="execution-log-truncated">{message('executionLog.notice.discarded', { count: props.dropped!() })}</p></Show>
        <Show
          when={entries().length > 0}
          fallback={<ProductEmptyState class="activity-log-empty" testId="activity-log-empty" title={message('activityLog.empty.title')} />}
        >
          <Show when={logWindow().active}>
            <VirtualSpacer space={logWindow().topSpace} />
          </Show>
          <For each={entries().slice(logWindow().start, logWindow().end)}>
            {(entry, offset) => {
              const index = () => logWindow().start + offset()
              return (<>
              <Show when={index() === 0 || dayKey(entries()[index() - 1]!.timestamp) !== dayKey(entry.timestamp)}>
                <div class="log-day">{dayLabel(entry.timestamp)}</div>
              </Show>
              <ProductLogRow
                time={<LogTimestamp timestamp={entry.timestamp} />}
                source={entry.source}
                {...(entry.severity === 'info' ? {} : { severity: { level: entry.severity === 'warn' ? 'warning' as const : 'error' as const, label: message(`executionLog.level.${entry.severity === 'warn' ? 'warning' : 'error'}`) } })}
              >{entry.message}</ProductLogRow>
            </>)
            }}
          </For>
          <Show when={logWindow().active}>
            <VirtualSpacer space={logWindow().bottomSpace} />
          </Show>
        </Show>
      </div>
      <ProductScrollbar />
      <Show when={!followsTail() && entries().length > 0}>
        <ProductButton icon={ArrowDownToLine} variant="secondary" size="compact" class="execution-log-resume" data-testid="activity-log-resume" onClick={jumpToTail}>{message('executionLog.action.jumpLatest')}</ProductButton>
      </Show>
    </section>
  )
}
