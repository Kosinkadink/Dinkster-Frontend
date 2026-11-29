/**
 * The node's problem box, drawn as a part of the node: one row-high line per
 * problem with the kind's icon, its row's name, the message and its action at
 * the right end, the action drawn as a list status line's action. Only the
 * icon and the message take the problem's color. It hangs below the node
 * as wide as its longest line up to a limit, where its lines wrap; the caller
 * places it and sets the limit.
 */
import { createEffect, For, onCleanup, onMount, Show } from 'solid-js'
import { CircleX, Info, TriangleAlert } from 'lucide-solid'
import { ProductTextButton } from './controls.js'

export type ProblemBoxKind = 'error' | 'warning' | 'info'

export interface ProblemBoxViewAction {
  readonly id: string
  readonly label: string
  readonly labels?: readonly string[]
  readonly disabled?: boolean
}

export interface ProblemBoxViewLine {
  /** Unique among the box's lines. */
  readonly key: string
  readonly kind: ProblemBoxKind
  /** The row the problem is on; absent for a problem of the node as a whole. */
  readonly row?: string
  /** The row's name as the node shows it. */
  readonly rowName?: string
  readonly message: string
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
  /** Top-left corner in the positioned parent's px. */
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
  createEffect(() => {
    if (element === undefined) return
    element.style.left = `${props.x}px`
    element.style.top = `${props.y}px`
    element.style.maxWidth = `${props.maxWidth}px`
    element.style.minWidth = `${props.minWidth}px`
  })
  const strongest = (): ProblemBoxKind =>
    props.lines.some((line) => line.kind === 'error') ? 'error'
      : props.lines.some((line) => line.kind === 'warning') ? 'warning' : 'info'
  return (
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
        onPointLine={props.onPointLine} onAction={props.onAction} />
    </div>
  )
}

/** The same problem sentence and actions in a node box or a Problems block. */
export function ProblemLines(props: {
  readonly lines: readonly ProblemBoxViewLine[]
  readonly highlighted?: string | undefined
  readonly onPointLine?: ((line: ProblemBoxViewLine | undefined) => void) | undefined
  readonly onAction?: ((line: ProblemBoxViewLine, action: string) => void) | undefined
}) {
  return (
      <For each={props.lines.map((line) => line.key)}>
        {(key) => {
          const line = () => props.lines.find((candidate) => candidate.key === key)!
          let element!: HTMLDivElement
          let text!: HTMLParagraphElement
          let actions: HTMLDivElement | undefined
          const placeAction = () => {
            if (!element.isConnected) return
            if (!actions || line().actions.length !== 1) {
              delete element.dataset.actionsBelow
              delete element.dataset.actionWraps
              return
            }
            const style = getComputedStyle(element)
            const width = element.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight)
            element.dataset.measuringAction = 'true'
            const actionWidth = actions.getBoundingClientRect().width
            const range = document.createRange()
            range.selectNodeContents(text)
            const messageWidth = range.getBoundingClientRect().width
            delete element.dataset.measuringAction
            const iconWidth = element.querySelector('svg')!.getBoundingClientRect().width
            element.dataset.actionWraps = String(actionWidth > width - iconWidth - parseFloat(style.columnGap))
            // A long fix gets its own line instead of squeezing the message beside it.
            element.dataset.actionsBelow = String(actionWidth > width / 3 &&
              messageWidth + actionWidth + iconWidth + 2 * parseFloat(style.columnGap) > width)
          }
          createEffect(() => {
            line()
            queueMicrotask(placeAction)
          })
          onMount(() => {
            const observer = new ResizeObserver(placeAction)
            observer.observe(element)
            if (actions) observer.observe(actions)
            void document.fonts?.ready.then(placeAction)
            onCleanup(() => observer.disconnect())
          })
          return <div
            ref={element}
            class="problem-box-line"
            data-testid="problem-box-line"
            data-kind={line().kind}
            aria-description={line().accessibleDescription}
            data-run={line().actions.some((action) => action.id === 'show-log') ? 'true' : undefined}
            data-stacked-actions={line().actions.length > 1 ? 'true' : undefined}
            data-row={line().row}
            data-highlighted={props.highlighted === key ? 'true' : undefined}
            onPointerEnter={() => props.onPointLine?.(line())}
          >
            <Show
              when={line().kind === 'error'}
              fallback={<Show when={line().kind === 'warning'} fallback={<Info class="problem-box-icon" aria-hidden="true" />}>
                <TriangleAlert class="problem-box-icon" aria-hidden="true" />
              </Show>}
            >
              <CircleX class="problem-box-icon" aria-hidden="true" />
            </Show>
            <p ref={text} class="problem-box-text">
              <Show when={line().rowName}>
                {(name) => <span class="problem-box-row">{name()}: </span>}
              </Show>
              <span class="problem-box-message">{line().message}</span>
            </p>
            <Show when={line().actions.length > 0}>
              <div ref={actions} class="problem-box-actions">
                <For each={line().actions.map((action) => action.id)}>
                  {(id) => {
                    const action = () => line().actions.find((candidate) => candidate.id === id)!
                    return <ProductTextButton
                      label={action().label}
                      labels={action().labels}
                      data-testid={`problem-box-${id}`}
                      disabled={action().disabled}
                      onClick={() => props.onAction?.(line(), id)}
                    />
                  }}
                </For>
              </div>
            </Show>
          </div>
        }}
      </For>
  )
}
