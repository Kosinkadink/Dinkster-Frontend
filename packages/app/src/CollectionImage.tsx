import { createEffect, createSignal, onCleanup, onMount, Show, type JSX } from 'solid-js'
import type { CollectionEntry } from '@dinkster/core'

/** The same cancellable thumbnail lifetime serves cards and selection details. */
export function CollectionImage(props: {
  readonly entry: Pick<CollectionEntry, 'thumbUrl' | 'thumbRender'>
  readonly class: string
  readonly alt: string
  readonly fallback: JSX.Element
  readonly loading?: 'lazy' | 'eager'
  readonly onError?: () => void
  readonly onLoad?: JSX.EventHandler<HTMLImageElement, Event>
}) {
  let host!: HTMLSpanElement
  const [visible, setVisible] = createSignal(props.loading === 'eager')
  const [failed, setFailed] = createSignal(false)
  const [rendered, setRendered] = createSignal<string>()
  onMount(() => {
    if (props.loading === 'eager') return
    const observer = new IntersectionObserver(([entry]) => setVisible(entry?.isIntersecting === true))
    observer.observe(host.parentElement!)
    onCleanup(() => observer.disconnect())
  })
  createEffect(() => {
    const direct = props.entry.thumbUrl
    const render = direct === undefined ? props.entry.thumbRender : undefined
    setRendered(undefined)
    setFailed(false)
    if (render === undefined || !visible()) return
    let live = true
    const abort = new AbortController()
    onCleanup(() => { live = false; abort.abort() })
    render(abort.signal).then(
      (url) => { if (live) setRendered(url) },
      () => { if (live) { setFailed(true); props.onError?.() } },
    )
  })
  return <span ref={host} class="collection-image"><Show when={!failed() ? props.entry.thumbUrl ?? rendered() : undefined} fallback={props.fallback}>
    {(url) => <img class={props.class} src={url()} alt={props.alt} loading={props.loading ?? 'lazy'} decoding="async"
      onError={() => { setFailed(true); props.onError?.() }} onLoad={props.onLoad} />}
  </Show></span>
}
