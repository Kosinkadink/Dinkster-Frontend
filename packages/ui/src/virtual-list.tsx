import {
  Show,
  createEffect,
  createMemo,
  createSignal,
  onCleanup,
  type Accessor,
} from 'solid-js'

export interface VirtualWindow {
  readonly active: boolean
  readonly start: number
  readonly end: number
  readonly topSpace: number
  readonly bottomSpace: number
}

export function VirtualSpacer(props: {
  readonly space: number
  readonly as?: 'div' | 'li' | undefined
  readonly gridSpanAll?: boolean | undefined
}) {
  return (
    <Show when={props.space > 0}>
      {props.as === 'li' ? (
        <li
          class="dinkster-virtual-spacer"
          data-grid-span={props.gridSpanAll ? 'all' : undefined}
          role="presentation"
          aria-hidden="true"
          ref={(el) => {
            createEffect(() => {
              el.style.height = `${props.space}px`
            })
          }}
        />
      ) : (
        <div
          class="dinkster-virtual-spacer"
          role="presentation"
          aria-hidden="true"
          ref={(el) => {
            createEffect(() => {
              el.style.height = `${props.space}px`
            })
          }}
        />
      )}
    </Show>
  )
}

export function createVirtualWindow(options: {
  readonly count: Accessor<number>
  readonly scrollElement: Accessor<HTMLElement | undefined>
  readonly rowHeight: number
  readonly columns?: Accessor<number> | undefined
  readonly overscanRows?: number | undefined
  readonly threshold?: number | undefined
  readonly pinnedIndex?: Accessor<number> | undefined
}): Accessor<VirtualWindow> {
  const overscan = options.overscanRows ?? 6
  const threshold = options.threshold ?? 80
  const [scrollTop, setScrollTop] = createSignal(0)
  const [viewportHeight, setViewportHeight] = createSignal(800)

  createEffect(() => {
    const el = options.scrollElement()
    if (!el) return
    const sync = () => {
      setScrollTop(el.scrollTop)
      if (el.clientHeight > 0) setViewportHeight(el.clientHeight)
    }
    sync()
    el.addEventListener('scroll', sync, { passive: true })
    const resize =
      typeof ResizeObserver === 'function' ? new ResizeObserver(sync) : undefined
    resize?.observe(el)
    onCleanup(() => {
      el.removeEventListener('scroll', sync)
      resize?.disconnect()
    })
  })

  return createMemo((): VirtualWindow => {
    const total = options.count()
    const cols = Math.max(1, options.columns?.() ?? 1)
    if (total <= threshold) {
      return { active: false, start: 0, end: total, topSpace: 0, bottomSpace: 0 }
    }
    const totalRows = Math.ceil(total / cols)
    const firstRow = Math.max(0, Math.floor(scrollTop() / options.rowHeight) - overscan)
    const visibleRows = Math.ceil(viewportHeight() / options.rowHeight) + overscan * 2
    let startRow = firstRow
    let endRow = Math.min(totalRows, firstRow + visibleRows)
    const pinned = options.pinnedIndex?.() ?? -1
    if (pinned >= 0 && pinned < total) {
      const pinnedRow = Math.floor(pinned / cols)
      if (pinnedRow < startRow) startRow = Math.max(0, pinnedRow - 1)
      if (pinnedRow >= endRow) endRow = Math.min(totalRows, pinnedRow + 2)
    }
    const start = startRow * cols
    const end = Math.min(total, endRow * cols)
    return {
      active: true,
      start,
      end,
      topSpace: startRow * options.rowHeight,
      bottomSpace: Math.max(0, (totalRows - endRow) * options.rowHeight),
    }
  })
}
