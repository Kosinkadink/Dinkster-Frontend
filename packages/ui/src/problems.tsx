import { batch, createEffect, createMemo, createSignal, For, onCleanup, onMount, Show, type JSX } from 'solid-js'
import type { LucideIcon } from 'lucide-solid'
import TriangleAlert from 'lucide-solid/icons/triangle-alert'
import Server from 'lucide-solid/icons/server'
import Box from 'lucide-solid/icons/box'
import { ProductButton } from './controls.js'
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
  /** A workspace notice has no node target and must remain readable in full. */
  readonly notice?: boolean
  /** The node's name; a subgraph node is named as a subgraph. */
  readonly title: string | MessageParts
  /** Where the node is, such as its subgraph; its marked names are drawn as names. */
  readonly context?: string | MessageParts
  readonly detail?: string
  readonly count?: number
  readonly lines: readonly ProblemBoxViewLine[]
}

export interface ProductProblemGroup {
  readonly key: string
  readonly title: string
  readonly kind?: 'error' | 'warning' | 'info'
  readonly open?: boolean
  readonly action?: { readonly label: string; readonly run: () => void; readonly disabled?: boolean; readonly pressed?: boolean }
}

/** A node keeps its attribution and actions when its lines fold into a problem group. */
export function ProductProblems(props: {
  readonly label: string
  readonly emptyLabel: string
  readonly showOnCanvasLabel: string
  readonly copyDetailsLabel: string
  readonly blocks: readonly ProductProblemBlock[]
  readonly details?: (block: ProductProblemBlock) => JSX.Element
  readonly groups?: readonly ProductProblemGroup[]
  readonly groupDetails?: (group: ProductProblemGroup) => JSX.Element
  readonly reveal?: { readonly key: string; readonly lineKey: string } | undefined
  readonly onReveal?: (() => void) | undefined
  readonly fixAll?: { readonly label: string; readonly icon?: LucideIcon | undefined; readonly run: () => void } | undefined
  readonly onActivate: (block: ProductProblemBlock) => void
  readonly onCopyDetails: (block: ProductProblemBlock) => void
  readonly onAction: (block: ProductProblemBlock, line: ProblemBoxViewLine, action: string) => void
}) {
  const blocks = createMemo(() => new Map(props.blocks.map((block) => [block.key, block])))
  const groups = createMemo(() => new Map(props.groups?.map((group) => [group.key, group])))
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
      if (atEnd) queueMicrotask(() => {
        if (panel.isConnected) scroll.scrollTop = scroll.scrollHeight
      })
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
        return <div ref={card} class="dinkster-problem-card" data-node-box={!block().notice && block().group !== 'packs' ? '' : undefined}
          tabIndex={shown() ? undefined : 0} aria-label={shown() ? undefined : messagePlainText(block().title)}
          onFocusIn={(event) => {
            setFocused(true)
            if (event.target === card) queueMicrotask(() => card.querySelector<HTMLElement>('.dinkster-context-menu')?.focus())
          }} onFocusOut={() => queueMicrotask(() => {
            setFocused(card.contains(document.activeElement) || card.querySelector('[aria-expanded="true"]') !== null)
          })}>
          <Show when={shown()}><Show when={!block().notice} fallback={
            <div class="dinkster-problem-block" data-key={key} data-notice>
              <ProblemLines lines={block().lines} onAction={(line, action) => props.onAction(block(), line, action)} />
            </div>
          }><ProductContextMenu
          label={messagePlainText(block().title)}
          onActivate={() => props.onActivate(block())}
          items={[
            { label: props.showOnCanvasLabel, onSelect: () => props.onActivate(block()) },
            { label: props.copyDetailsLabel, copy: true, onSelect: () => props.onCopyDetails(block()) },
          ]}>
          <div class="dinkster-problem-block" data-key={key}>
            <Show when={block().group !== 'packs'}>
              <div class="dinkster-problem-node-heading">
                <strong><ProductMessageText parts={block().title} /></strong>{' '}
                <Show when={block().context}>{(context) => <><span class="dinkster-metadata"><ProductMessageText parts={context()} /></span>{' '}</>}</Show>
                <Show when={block().detail}>{(detail) => <>{detail()}</>}</Show>
              </div>
            </Show>
            <ProblemLines lines={block().lines} compact={block().group === 'packs'} actionsBeside={block().group !== 'packs'} leading={() => <Show when={block().group === 'packs'}>
              <strong><Box class="dinkster-problem-pack-icon" aria-hidden="true" /><ProductMessageText parts={block().title} /></strong>{' '}
              <Show when={block().context}>{(context) => <><span class="dinkster-metadata"><ProductMessageText parts={context()} /></span>{' '}</>}</Show>
              <Show when={block().detail}>{(detail) => <>{detail()}{' '}</>}</Show>
            </Show>} onAction={(line, action) => props.onAction(block(), line, action)} />
          </div>
          </ProductContextMenu></Show>
          {props.details?.(block())}</Show>
        </div>
      }}</For>
  return <div ref={panel} class="dinkster-problems" aria-label={props.label}>
    <Show when={props.blocks.length > 0} fallback={<Show when={props.emptyLabel}><ProductPanelMessage tone="empty" message={props.emptyLabel} /></Show>}>
      <For each={[...groups().keys()]}>{(key) => {
        const group = () => groups().get(key)!
        const members = () => props.blocks.filter((block) => block.group === key)
        const action = (): ProductProblemGroup['action'] => group().action ?? (key === 'stops' ? props.fixAll : undefined)
        let scroll!: HTMLDivElement
        return <Show when={members().length > 0}>
          <div class="dinkster-problem-group" data-kind={group().kind} data-group={key}>
            <ProductDisclosure open={groupOpen(group())} onToggle={(open) => {
              setClosed((previous) => { const next = new Set(previous); if (open) next.delete(key); else next.add(key); return next })
              if (open) setOpened((previous) => new Set([...previous, key]))
            }} title={<><span class="dinkster-problem-group-title"><Show when={group().kind === 'info'} fallback={<TriangleAlert class="dinkster-problem-group-icon" aria-hidden="true" />}>
              <Server class="dinkster-problem-group-icon" aria-hidden="true" />
            </Show><strong>{group().title}</strong><span class="dinkster-metadata">{members().reduce((count, block) => count + (block.count ?? block.lines.length), 0)}</span>
              </span><Show when={groupOpen(group()) && members().flatMap((block) => block.lines).filter((line) => line.actions.length > 0).length > 1 && action()}>{(action) =>
                <span class="dinkster-problem-group-action"><ProductButton density="panel" fill="solid"
                  disabled={action().disabled}
                  aria-pressed={action().pressed}
                  onClick={(event) => {
                    event.preventDefault()
                    event.stopPropagation()
                    setClosed((previous) => { const next = new Set(previous); next.delete(key); return next })
                    setOpened((previous) => new Set([...previous, key]))
                    action().run()
                  }}>{action().label}</ProductButton></span>
              }</Show>
            </>}>
              {props.groupDetails?.(group())}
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
