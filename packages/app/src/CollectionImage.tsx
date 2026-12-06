import { createEffect, createMemo, createSignal, onCleanup, onMount, Show, type JSX } from 'solid-js'
import type { CollectionEntry } from '@dinkster/core'

const visibilityTargets = new Map<Element, Set<(visible: boolean) => void>>()
let visibilityObserver: IntersectionObserver | undefined

/** The same cancellable thumbnail lifetime serves cards and selection details. */
export function CollectionImage(props: {
  readonly entry: Pick<CollectionEntry, 'thumbUrl' | 'thumbRender' | 'thumbKey'>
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
  const [loaded, setLoaded] = createSignal<string>()
  onMount(() => {
    visibilityObserver ??= new IntersectionObserver((entries) => {
      for (const entry of entries)
        for (const update of visibilityTargets.get(entry.target) ?? []) update(entry.isIntersecting)
    })
    const target = host.parentElement!
    const updates = visibilityTargets.get(target) ?? new Set<(visible: boolean) => void>()
    updates.add(setVisible)
    visibilityTargets.set(target, updates)
    visibilityObserver.observe(target)
    onCleanup(() => {
      updates.delete(setVisible)
      if (updates.size === 0) {
        visibilityTargets.delete(target)
        visibilityObserver?.unobserve(target)
      }
      if (visibilityTargets.size === 0) {
        visibilityObserver?.disconnect()
        visibilityObserver = undefined
      }
    })
  })
  const rendition = createMemo(() => ({ direct: props.entry.thumbUrl, key: props.entry.thumbKey, render: props.entry.thumbRender }), undefined, {
    equals: (before, after) => before.direct === after.direct && (before.key !== undefined && after.key !== undefined
      ? before.key === after.key : before.render === after.render),
  })
  createEffect(() => {
    const { direct, render: renderer } = rendition()
    const render = direct === undefined ? renderer : undefined
    setRendered(undefined)
    setLoaded(undefined)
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
  return <span ref={host} class="collection-image">
    <Show when={!failed() && (props.entry.thumbUrl !== undefined || props.entry.thumbRender !== undefined)} fallback={props.fallback}>
      <Show when={props.entry.thumbUrl ?? rendered()} fallback={<span class={props.class} classList={{ 'collection-image-pending': true }} aria-hidden="true" />}>
        {(url) => <img class={props.class} classList={{ 'collection-image-pending': loaded() !== url() }} src={url()} alt={props.alt} loading={props.loading ?? 'lazy'} decoding="async"
          onError={() => { setFailed(true); props.onError?.() }} onLoad={(event) => {
            setLoaded(event.currentTarget.getAttribute('src') ?? undefined)
            props.onLoad?.(event)
          }} />}
      </Show>
    </Show>
  </span>
}
