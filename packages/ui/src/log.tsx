import { createEffect, createSignal, onCleanup, onMount, Show, type JSX } from 'solid-js'

/** Keeps both ends of a name visible, with the full name available only when cut. */
export function ProductMiddleText(props: { readonly text: string }) {
  let element!: HTMLSpanElement
  const [visible, setVisible] = createSignal(props.text)
  const measure = () => {
    const text = props.text
    const width = element.clientWidth
    if (width === 0) { setVisible(text); return }
    const context = document.createElement('canvas').getContext('2d')
    if (!context) return
    context.font = getComputedStyle(element).font
    if (context.measureText(text).width <= width) { setVisible(text); return }
    const characters = Array.from(text)
    let low = 0
    let high = characters.length
    const shortened = (count: number) => characters.slice(0, Math.ceil(count / 2)).join('') + '...' + characters.slice(characters.length - Math.floor(count / 2)).join('')
    while (low < high) {
      const count = Math.ceil((low + high) / 2)
      if (context.measureText(shortened(count)).width <= width) low = count
      else high = count - 1
    }
    setVisible(shortened(low))
  }
  createEffect(() => { props.text; queueMicrotask(measure) })
  onMount(() => {
    let live = true
    const observer = new ResizeObserver(measure)
    observer.observe(element)
    void document.fonts?.ready.then(() => { if (live) measure() })
    onCleanup(() => { live = false; observer.disconnect() })
  })
  return <span ref={element} class="dinkster-middle-text" data-full-text={props.text} data-tooltip-label={visible() === props.text ? undefined : props.text}>
    <span>{visible()}</span>
  </span>
}

/** A log's facts share one filled feed; severity is never conveyed by color alone. */
export function ProductLogRow(props: {
  readonly time: JSX.Element
  readonly source: JSX.Element
  readonly children: JSX.Element
  readonly severity?: { readonly level: 'warning' | 'error'; readonly label: string } | undefined
  readonly detail?: JSX.Element
  readonly testId?: string
  readonly dataAttributes?: Readonly<Record<`data-${string}`, string | undefined>>
}) {
  return <div class="dinkster-log-row" data-testid={props.testId}
    data-level={props.dataAttributes?.['data-level']}
    data-source={props.dataAttributes?.['data-source']}
    data-origin={props.dataAttributes?.['data-origin']}>
    <span class="dinkster-log-time">{props.time}</span>
    <span class="dinkster-log-source">{props.source}</span>
    <div class="dinkster-log-message">
      <Show when={props.severity}>{(severity) =>
        <span class="dinkster-log-severity" data-level={severity().level}>
          <i aria-hidden="true" />{severity().label}
        </span>
      }</Show>
      {props.children}
      <Show when={props.detail}><div class="dinkster-log-detail">{props.detail}</div></Show>
    </div>
  </div>
}
