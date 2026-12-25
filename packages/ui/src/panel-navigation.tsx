import { createEffect, createMemo, createSignal, on, Show, type JSX } from 'solid-js'

/** Keep the parent mounted so its virtual window and search survive Back. */
export function ProductPanelNavigation(props: {
  forward: boolean
  children: JSX.Element
  detail: () => JSX.Element
}) {
  let parent!: HTMLDivElement
  let detail!: HTMLDivElement
  let origin: HTMLElement | undefined
  const [direction, setDirection] = createSignal<'forward' | 'back'>()
  // Navigating inside the detail must not refocus the outer page.
  const showingDetail = createMemo(() => props.forward)
  createEffect(on(showingDetail, forward => {
    if (forward) parent.querySelectorAll('video, audio').forEach(element => (element as HTMLMediaElement).pause())
    if (forward && document.activeElement instanceof HTMLElement && parent.contains(document.activeElement)) {
      origin = document.activeElement
    }
    setDirection(forward ? 'forward' : 'back')
    queueMicrotask(() => {
      if (!parent.isConnected || props.forward !== forward) return
      const view = forward ? detail : parent
      const target = !forward && origin?.isConnected ? origin : view.querySelector<HTMLElement>('button:enabled') ?? view
      target.focus({ preventScroll: true })
    })
  }, { defer: true }))
  return <div class="product-panel-navigation" data-direction={direction()}>
    <div ref={parent} tabIndex={-1} inert={props.forward} hidden={props.forward}>{props.children}</div>
    <Show when={props.forward}><div ref={detail} tabIndex={-1}>{props.detail()}</div></Show>
  </div>
}
