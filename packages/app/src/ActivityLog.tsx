import { createEffect, createMemo, createSignal, For, onCleanup, onMount, Show, type JSX } from 'solid-js'
import { activeLocale, formatDate } from '@dinkster/core'
import { ProductErrorBanner, ProductLogRow } from '@dinkster/ui'
import Copy from 'lucide-solid/icons/copy'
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

export function LogTimestamp(props: { readonly timestamp: number; readonly class: string }) {
  const locale = useSignal(activeLocale)
  const timestamp = () => { locale(); return formatActivityTimestamp(props.timestamp) }
  return (
    <time class={props.class} datetime={new Date(props.timestamp).toISOString()}>
      {timestamp()}
    </time>
  )
}

export function LogCopyButton(props: { readonly list: () => HTMLDivElement | undefined }) {
  const message = useAppMessage()
  const [copied, setCopied] = createSignal(false)
  const [error, setError] = createSignal(false)
  let timer: ReturnType<typeof setTimeout> | undefined
  let live = true
  onCleanup(() => { live = false; clearTimeout(timer) })
  const copy = async () => {
    const lines = Array.from(props.list()?.querySelectorAll('.dinkster-log-row') ?? [], (row) => {
      const content = row.querySelector('.dinkster-log-message')!.cloneNode(true) as HTMLElement
      const severity = content.querySelector('.dinkster-log-severity')
      const level = severity?.textContent ?? message('executionLog.level.info')
      severity?.remove()
      return [row.querySelector('time')?.textContent, row.querySelector('.dinkster-log-source')?.textContent, level, content.textContent]
        .map((value) => (value ?? '').replace(/\r?\n/g, '\\n')).join(' | ')
    })
    setError(false)
    try {
      await navigator.clipboard.writeText(lines.join('\n'))
      if (!live) return
      setCopied(true)
      clearTimeout(timer)
      timer = setTimeout(() => setCopied(false), 2000)
    } catch {
      if (live) { setCopied(false); setError(true) }
    }
  }
  return <>
    <ProductButton variant="ghost" size="compact" class="log-copy" data-testid="log-copy"
      labels={[message('log.copy'), message('log.copied')]} onClick={() => void copy()}>
      <span class="log-copy-label"><Copy class="dinkster-icon" aria-hidden="true" />{message(copied() ? 'log.copied' : 'log.copy')}</span>
    </ProductButton>
    <Show when={error()}><ProductErrorBanner onDismiss={() => setError(false)}>{message('log.copyFailed')}</ProductErrorBanner></Show>
  </>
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
  const [followsTail, setFollowsTail] = createSignal(true)
  let lastScrollHeight = 0
  let lastClientHeight = 0

  const rememberGeometry = (): void => {
    if (!list) return
    lastScrollHeight = list.scrollHeight
    lastClientHeight = list.clientHeight
  }

  const updateTailPreference = (): void => {
    if (!list) return
    const geometryChanged = list.scrollHeight !== lastScrollHeight || list.clientHeight !== lastClientHeight
    if (!geometryChanged) {
      setFollowsTail(list.scrollHeight - list.scrollTop - list.clientHeight <= 8)
    }
    rememberGeometry()
  }

  const followTail = (): void => {
    if (list && followsTail()) list.scrollTop = list.scrollHeight
    rememberGeometry()
  }

  onMount(() => {
    rememberGeometry()
    const observer = new ResizeObserver(() => queueMicrotask(followTail))
    if (list) observer.observe(list)
    onCleanup(() => observer.disconnect())
  })

  createEffect(() => {
    const entryCount = entries().length
    queueMicrotask(() => {
      if (!list) return
      if (entryCount === 0) {
        setFollowsTail(true)
        list.scrollTop = 0
      } else followTail()
    })
  })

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
        <Show when={props.onClear}><ProductButton icon={CircleX} variant="ghost" size="compact" class="log-clear" data-testid="logs-clear" onClick={props.onClear}>
          {message('shell.action.clear')}
        </ProductButton></Show>
        <Show when={entries().length > 0}><LogCopyButton list={() => list} /></Show>
      </div>
      <div
        class="activity-log-list dinkster-log-feed"
        data-testid="activity-log-list"
        ref={list}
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
          <For each={entries()}>
            {(entry, index) => (<>
              <Show when={index() === 0 || dayKey(entries()[index() - 1]!.timestamp) !== dayKey(entry.timestamp)}>
                <div class="log-day">{dayLabel(entry.timestamp)}</div>
              </Show>
              <ProductLogRow
                time={<LogTimestamp class="activity-log-time" timestamp={entry.timestamp} />}
                source={entry.source}
                {...(entry.severity === 'info' ? {} : { severity: { level: entry.severity === 'warn' ? 'warning' as const : 'error' as const, label: message(`executionLog.level.${entry.severity === 'warn' ? 'warning' : 'error'}`) } })}
              >{entry.message}</ProductLogRow>
            </>
            )}
          </For>
        </Show>
      </div>
      <Show when={!followsTail() && entries().length > 0}>
        <ProductButton icon={ArrowDownToLine} variant="secondary" size="compact" class="execution-log-resume" data-testid="activity-log-resume" onClick={() => {
          setFollowsTail(true)
          followTail()
        }}>{message('executionLog.action.jumpLatest')}</ProductButton>
      </Show>
    </section>
  )
}
