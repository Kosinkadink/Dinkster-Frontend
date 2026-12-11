import { batch, createEffect, createMemo, createSignal, For, onCleanup, onMount, Show } from 'solid-js'
import type { LucideIcon } from 'lucide-solid'
import { ProductButton, ProductSegmented } from './controls.js'
import { ProductDisclosure } from './account.js'
import { ProductScrollbar } from './scroll.js'
import { ProductContextMenu } from './menu.js'
import { ProblemLines, type ProblemBoxViewLine } from './problem-box.js'
import { ProductPanelMessage } from './messages.js'
import { ProductMessageText } from './name-chip.js'
import { messagePlainText, type MessageParts } from '@dinkster/core'

export interface ProductProblemBlock {
  readonly key: string
  readonly group?: string
  /** The node's name; a subgraph node is named as a subgraph. */
  readonly title: string | MessageParts
  /** Where the node is, such as its subgraph; its marked names are drawn as names. */
  readonly context?: string | MessageParts
  readonly detail?: string
  readonly lines: readonly ProblemBoxViewLine[]
}

/** A node keeps its attribution and actions when its lines fold into a problem group. */
export function ProductProblems(props: {
  readonly label: string
  readonly scope: 'workflow' | 'selection'
  readonly workflowLabel: string
  readonly selectionLabel: string
  readonly emptyLabel: string
  readonly showOnCanvasLabel: string
  readonly copyDetailsLabel: string
  readonly blocks: readonly ProductProblemBlock[]
  readonly groups?: readonly { readonly key: string; readonly title: string; readonly kind?: 'error' | 'warning'; readonly open?: boolean }[]
  readonly reveal?: { readonly key: string; readonly lineKey: string } | undefined
  readonly onReveal?: (() => void) | undefined
  readonly fixAll?: { readonly label: string; readonly icon?: LucideIcon | undefined; readonly run: () => void } | undefined
  readonly onScopeChange: (scope: 'workflow' | 'selection') => void
  readonly onActivate: (block: ProductProblemBlock) => void
  readonly onCopyDetails: (block: ProductProblemBlock) => void
  readonly onAction: (block: ProductProblemBlock, line: ProblemBoxViewLine, action: string) => void
}) {
  const blocks = createMemo(() => new Map(props.blocks.map((block) => [block.key, block])))
  const [closed, setClosed] = createSignal<ReadonlySet<string>>(new Set())
  const [opened, setOpened] = createSignal<ReadonlySet<string>>(new Set())
  const groupOpen = (group: NonNullable<typeof props.groups>[number]) =>
    props.reveal !== undefined && blocks().get(props.reveal.key)?.group === group.key ||
    (group.open !== false || opened().has(group.key)) && !closed().has(group.key)
  const cards = new Map<Element, { visible: (value: boolean) => void; size: (height: number) => void }>()
  let visibility: IntersectionObserver | undefined
  let sizes: ResizeObserver | undefined
  let panel!: HTMLDivElement
  onMount(() => {
    let root = panel.parentElement
    while (root !== null && !/^(?:auto|scroll)$/u.test(getComputedStyle(root).overflowY)) root = root.parentElement
    const scroll = root ?? document.documentElement
    visibility = new IntersectionObserver((entries) => {
      const atEnd = scroll.scrollTop > 0 && scroll.scrollHeight - scroll.clientHeight - scroll.scrollTop < 1
      const width = scroll.clientWidth
      batch(() => {
        for (const entry of entries) {
          // A queued intersection from before a resize must not hide a now-visible card.
          if (!entry.isIntersecting && entry.rootBounds && Math.abs(entry.rootBounds.width - width) >= 1) continue
          cards.get(entry.target)?.visible(entry.isIntersecting)
        }
      })
      // Replacing estimated heights must not move the final card away from a jump to the end.
      if (atEnd) queueMicrotask(() => { if (panel.isConnected) scroll.scrollTop = scroll.scrollHeight })
    }, { root, rootMargin: '160px 0px' })
    sizes = new ResizeObserver((entries) => {
      for (const entry of entries) cards.get(entry.target)?.size(entry.contentRect.height)
    })
    for (const card of cards.keys()) { visibility.observe(card); sizes.observe(card) }
  })
  onCleanup(() => { visibility?.disconnect(); sizes?.disconnect() })
  const rows = (keys: () => readonly string[]) => <For each={keys()}>{(key) => {
        const block = () => blocks().get(key)!
        const [visible, setVisible] = createSignal(typeof window === 'undefined')
        const [focused, setFocused] = createSignal(false)
        const [height, setHeight] = createSignal<number>()
        const shown = () => visible() || focused() || props.reveal?.key === key
        let card!: HTMLDivElement
        createEffect(() => {
          card.style.height = shown() ? '' : height() === undefined
            ? `calc(var(--dinkster-control-compact-height) * ${block().lines.length})` : `${height()}px`
        })
        onMount(() => {
          cards.set(card, { visible: setVisible, size: (height) => { if (shown()) setHeight(height) } })
          visibility?.observe(card)
          sizes?.observe(card)
        })
        onCleanup(() => { cards.delete(card); visibility?.unobserve(card); sizes?.unobserve(card) })
        createEffect(() => {
          const reveal = props.reveal
          if (reveal?.key !== key) return
          queueMicrotask(() => {
            if (!card.isConnected || props.reveal !== reveal) return
            const line = [...card.querySelectorAll<HTMLElement>('.problem-box-line')].find((line) => line.dataset['key'] === reveal.lineKey)
            if (line === undefined) return
            line.scrollIntoView({ block: 'nearest' })
            line.focus({ preventScroll: true })
            props.onReveal?.()
          })
        })
        return <div ref={card} class="dinkster-problem-card"
          tabIndex={shown() ? undefined : 0} aria-label={shown() ? undefined : messagePlainText(block().title)}
          onFocusIn={(event) => {
            setFocused(true)
            if (event.target === card) queueMicrotask(() => card.querySelector<HTMLElement>('.dinkster-context-menu')?.focus())
          }} onFocusOut={() => queueMicrotask(() => {
            setFocused(card.contains(document.activeElement) || card.querySelector('[aria-expanded="true"]') !== null)
          })}>
          <Show when={shown()}><ProductContextMenu
          label={messagePlainText(block().title)}
          onActivate={() => props.onActivate(block())}
          items={[
            { label: props.showOnCanvasLabel, onSelect: () => props.onActivate(block()) },
            { label: props.copyDetailsLabel, onSelect: () => props.onCopyDetails(block()) },
          ]}>
          <div class="dinkster-problem-block" data-key={key}>
            <ProblemLines lines={block().lines} leading={() => <>
              <strong><ProductMessageText parts={block().title} /></strong>{' '}
              <Show when={block().context}>{(context) => <><span class="dinkster-metadata"><ProductMessageText parts={context()} /></span>{' '}</>}</Show>
              <Show when={block().detail}>{(detail) => <>{detail()}{' '}</>}</Show>
            </>} onAction={(line, action) => props.onAction(block(), line, action)} />
          </div>
          </ProductContextMenu></Show>
        </div>
      }}</For>
  return <div ref={panel} class="dinkster-problems">
    <div class="dinkster-problems-toolbar">
      <ProductSegmented label={props.label} value={props.scope} options={[
        { value: 'workflow', label: props.workflowLabel },
        { value: 'selection', label: props.selectionLabel },
      ]} onChange={(value) => props.onScopeChange(value as 'workflow' | 'selection')} />
      <Show when={props.fixAll}>{(action) => <ProductButton icon={action().icon} fill="outline" onClick={action().run}>{action().label}</ProductButton>}</Show>
    </div>
    <Show when={props.blocks.length > 0} fallback={<Show when={props.emptyLabel}><ProductPanelMessage message={props.emptyLabel} /></Show>}>
      <For each={props.groups}>{(group) => {
        const members = () => props.blocks.filter((block) => block.group === group.key)
        let scroll!: HTMLDivElement
        return <Show when={members().length > 0}>
          <div class="dinkster-problem-group" data-kind={group.kind} data-group={group.key}>
            <ProductDisclosure open={groupOpen(group)} onToggle={(open) => {
              setClosed((previous) => { const next = new Set(previous); if (open) next.delete(group.key); else next.add(group.key); return next })
              if (open) setOpened((previous) => new Set([...previous, group.key]))
            }} title={<><strong>{group.title}</strong><span class="dinkster-metadata">{members().reduce((count, block) => count + block.lines.length, 0)}</span></>}>
              <div ref={scroll} class="dinkster-problem-group-list">{rows(() => members().map((block) => block.key))}</div>
              <ProductScrollbar target={() => scroll} />
            </ProductDisclosure>
          </div>
        </Show>
      }}</For>
      {rows(() => props.blocks.filter((block) => block.group === undefined).map((block) => block.key))}
    </Show>
  </div>
}
