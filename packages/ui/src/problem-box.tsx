/**
 * The node's problem box, drawn as a part of the node: one row-high line per
 * problem with the kind's icon, its row's name, the message and its action at
 * the right end, the action drawn as a quiet button in its product role.
 * The icon and the message take the problem's color. It hangs below the node
 * as wide as its longest line up to a limit, where its lines wrap; the caller
 * places it and sets the limit.
 */
import { createEffect, createSignal, For, onCleanup, onMount, Show, type JSX } from 'solid-js'
import CircleX from 'lucide-solid/icons/circle-x'
import Info from 'lucide-solid/icons/info'
import TriangleAlert from 'lucide-solid/icons/triangle-alert'
import type { LucideIcon } from 'lucide-solid'
import { canvasPaintTokens } from '@dinkster/canvas'
import type { MessageName, MessageParts } from '@dinkster/core'
import { ProductButton, ProductIconButton, ProductSpinner, type ProductRole } from './controls.js'
import { ProductMessageText } from './name-chip.js'
import { ProductScrollbar } from './scroll.js'
import { createMessageLayout } from './message-layout.js'
import { ProductTooltip } from './tooltip.js'
import { useProductStrings } from './strings.js'

export type ProblemBoxKind = 'error' | 'warning' | 'info'

export interface ProblemBoxViewAction {
  readonly id: string
  readonly label: string
  readonly icon?: LucideIcon | undefined
  readonly labels?: readonly string[]
  readonly disabled?: boolean
  readonly pending?: boolean
  readonly intent?: ProductRole | undefined
  readonly description?: string | undefined
  readonly pressed?: boolean | undefined
}

/** Clickable help uses the same anchored surface as the application's tooltips. */
export function ProductActionInfo(props: { readonly description: string }) {
  const strings = useProductStrings()
  const [anchor, setAnchor] = createSignal<HTMLButtonElement>()
  onMount(() => {
    const dismiss = (event: PointerEvent) => {
      if (event.target instanceof Element && event.target.closest('.app-tooltip')) return
      if (event.target instanceof Node && !anchor()?.contains(event.target)) setAnchor(undefined)
    }
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || !anchor()) return
      event.preventDefault()
      event.stopPropagation()
      setAnchor(undefined)
    }
    document.addEventListener('pointerdown', dismiss)
    document.addEventListener('keydown', escape, true)
    onCleanup(() => {
      document.removeEventListener('pointerdown', dismiss)
      document.removeEventListener('keydown', escape, true)
    })
  })
  return <>
    <ProductIconButton icon={Info} label={strings.contextHelp} data-tooltip-label={undefined} aria-expanded={anchor() !== undefined}
      onClick={(event) => { event.stopPropagation(); setAnchor(anchor() === event.currentTarget ? undefined : event.currentTarget) }} />
    <Show when={anchor()}>{(element) => <ProductTooltip label={strings.contextHelp} scrollable
      tip={{ element: element(), x: 0, y: 0, detailed: false, lines: props.description.split('\n') }} />}</Show>
  </>
}

export interface ProblemBoxViewLine {
  /** Unique among the box's lines. */
  readonly key: string
  readonly kind: ProblemBoxKind
  readonly working?: boolean
  /** The row the problem is on; absent for a problem of the node as a whole. */
  readonly row?: string
  /** The row's name as the node shows it; a plain name is an input's. */
  readonly rowName?: string | MessageName
  /** The sentence; its marked names are drawn as names. */
  readonly message: string | MessageParts
  readonly accessibleDescription?: string
  readonly actions: readonly ProblemBoxViewAction[]
}

export function ProblemBox(props: {
  readonly nodeId: string
  /** The box's accessible name, such as "Problems of Generate image". */
  readonly label: string
  readonly lines: readonly ProblemBoxViewLine[]
  readonly notice?: string
  /** Key of the line drawn highlighted. */
  readonly highlighted?: string
  /** Preferred top-left in the positioned parent's px; the box stays within its horizontal margins. */
  readonly x: number
  readonly y: number
  /** Widest the box gets in the same px, where its lines wrap; up to it, the box is as wide as its longest line. */
  readonly maxWidth: number
  /** Narrowest the box gets in the same px. */
  readonly minWidth: number
  readonly onPointLine?: (line: ProblemBoxViewLine | undefined) => void
  readonly onAction?: (line: ProblemBoxViewLine, action: string) => void
  readonly ref?: (element: HTMLDivElement) => void
}) {
  let element: HTMLDivElement | undefined
  const place = (): void => {
    if (element === undefined) return
    const parent = element.offsetParent
    const margin = canvasPaintTokens.badge.tab.problemBox.paneMargin
    const maxWidth = parent instanceof HTMLElement
      ? Math.min(props.maxWidth, Math.max(0, parent.clientWidth - 2 * margin)) : props.maxWidth
    element.style.top = `${props.y}px`
    element.style.maxWidth = `${maxWidth}px`
    element.style.minWidth = `${Math.min(props.minWidth, maxWidth)}px`
    element.style.left = `${parent instanceof HTMLElement
      ? Math.max(margin, Math.min(props.x, parent.clientWidth - element.offsetWidth - margin))
      : props.x}px`
  }
  createEffect(place)
  onMount(() => {
    if (element === undefined) return
    const observer = new ResizeObserver(place)
    observer.observe(element)
    if (element.offsetParent instanceof HTMLElement) observer.observe(element.offsetParent)
    onCleanup(() => observer.disconnect())
  })
  const strongest = (): ProblemBoxKind =>
    props.lines.some((line) => line.kind === 'error') ? 'error'
      : props.lines.some((line) => line.kind === 'warning') ? 'warning' : 'info'
  return (
    <>
    <div
      ref={(el) => {
        element = el
        props.ref?.(el)
      }}
      class="problem-box"
      data-testid="problem-box"
      data-node={props.nodeId}
      data-kind={strongest()}
      role="dialog"
      aria-label={props.label}
      onPointerLeave={() => props.onPointLine?.(undefined)}
    >
      <Show when={props.notice}>{(notice) => <p class="problem-box-notice">{notice()}</p>}</Show>
      <ProblemLines lines={props.lines} highlighted={props.highlighted}
        availableWidth={() => {
          const style = getComputedStyle(element!)
          return parseFloat(style.maxWidth) - parseFloat(style.borderLeftWidth) - parseFloat(style.borderRightWidth)
        }}
        onPointLine={props.onPointLine} onAction={props.onAction} />
    </div>
    <ProductScrollbar target={() => element} />
    </>
  )
}

/** A double-quoted name with the punctuation right after it, kept on one line unless it is wider than the line. */
const quotedRun = /("[^"\n]+"[.,;:!?)]*)/

/** The same problem sentence and actions in a node box or a Problems block. */
export function ProblemLines(props: {
  readonly lines: readonly ProblemBoxViewLine[]
  readonly availableWidth?: () => number
  readonly compact?: boolean
  readonly actionsBeside?: boolean
  readonly leading?: () => JSX.Element
  readonly highlighted?: string | undefined
  readonly onPointLine?: ((line: ProblemBoxViewLine | undefined) => void) | undefined
  readonly onAction?: ((line: ProblemBoxViewLine, action: string) => void) | undefined
}) {
  return (
      <For each={props.lines.map((line) => line.key)}>
        {(key) => {
          const line = () => props.lines.find((candidate) => candidate.key === key)!
          let element!: HTMLDivElement
          if (!props.compact && !props.actionsBeside) createMessageLayout(() => element, props.availableWidth)
          return <div
            ref={element}
            class="problem-box-line"
            data-testid="problem-box-line"
            data-key={key}
            tabIndex={-1}
            data-kind={line().kind}
            data-working={line().working ? 'true' : undefined}
            data-compact={props.compact ? '' : undefined}
            aria-description={line().accessibleDescription}
            data-run={line().actions.some((action) => action.id === 'show-log') ? 'true' : undefined}
            data-row={line().row}
            data-highlighted={props.highlighted === key ? 'true' : undefined}
            onPointerEnter={() => props.onPointLine?.(line())}
          >
            <Show when={line().working} fallback={<Show
              when={line().kind === 'error'}
              fallback={<Show when={line().kind === 'warning'} fallback={<Info class="problem-box-icon" aria-hidden="true" />}>
                <TriangleAlert class="problem-box-icon" aria-hidden="true" />
              </Show>}
            >
              <CircleX class="problem-box-icon" aria-hidden="true" />
            </Show>}><span class="problem-box-icon"><ProductSpinner /></span></Show>
            <p class="problem-box-text" data-message-copy>
              {props.compact ? <span class="problem-box-leading">{props.leading?.()}</span> : props.leading?.()}
              <Show when={line().rowName}>
                {(name) => <><span class="problem-box-row"><ProductMessageText
                  parts={[typeof name() === 'string' ? { kind: 'input', text: name() as string } : name() as MessageName]} /></span>{' '}</>}
              </Show>
              <span class="problem-box-message">
                <ProductMessageText parts={line().message} text={(run) => <For each={run.split(quotedRun)}>{(part, index) =>
                  index() % 2 === 1 ? <span class="problem-box-quoted">{part}</span> : part}</For>} />
              </span>
            </p>
            <Show when={line().actions.length > 0}>
              <div class="problem-box-actions" data-message-actions>
                <For each={line().actions.map((action) => action.id)}>
                  {(id) => {
                    const action = () => line().actions.find((candidate) => candidate.id === id)!
                    return <><ProductButton density="panel"
                      intent={action().intent ?? 'neutral'}
                      icon={action().icon} labels={action().labels}
                      aria-pressed={action().pressed}
                      data-testid={`problem-box-${id}`} disabled={action().disabled} pending={action().pending === true}
                      onClick={() => props.onAction?.(line(), id)}>{action().label}</ProductButton>
                      <Show when={action().description}>{(description) => <ProductActionInfo description={description()} />}</Show>
                    </>
                  }}
                </For>
              </div>
            </Show>
          </div>
        }}
      </For>
  )
}
