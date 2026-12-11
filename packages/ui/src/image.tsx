import { createEffect, createMemo, createSignal, onCleanup, onMount, Show, type JSX } from 'solid-js'
import Image from 'lucide-solid/icons/image'
import { ProductIcon } from './controls.js'

const visibilityTargets = new Map<Element, Set<(visible: boolean) => void>>()
let visibilityObserver: IntersectionObserver | undefined

export function ProductImageUnavailable() {
  return (
    <span
      class="dinkster-image-unavailable"
      role="img"
      aria-label="Image unavailable"
    >
      <ProductIcon icon={Image} />
    </span>
  )
}

export function ProductImage(props: {
  readonly src: string | undefined
  readonly alt: string
  readonly render?: ((signal?: AbortSignal) => Promise<string>) | undefined
  readonly sourceKey?: string | undefined
  readonly place?: 'collection' | 'preview' | 'run' | 'viewer' | 'tooltip'
  readonly width?: number | undefined
  readonly height?: number | undefined
  readonly fit?: boolean | undefined
  readonly checker?: boolean | undefined
  readonly placement?: { readonly width: string; readonly height: string; readonly left: string; readonly top: string } | undefined
  readonly fallback?: JSX.Element
  readonly loading?: 'lazy' | 'eager'
  readonly draggable?: boolean
  readonly onError?: (() => void) | undefined
  readonly onLoad?: JSX.EventHandler<HTMLImageElement, Event>
}) {
  let host!: HTMLSpanElement
  const [visible, setVisible] = createSignal(props.loading === 'eager')
  const [failed, setFailed] = createSignal(false)
  const [rendered, setRendered] = createSignal<string>()
  const [loaded, setLoaded] = createSignal<string>()
  const rendition = createMemo(() => ({ direct: props.src, key: props.sourceKey, render: props.render }), undefined, {
    equals: (before, after) => before.direct === after.direct && (before.key !== undefined && after.key !== undefined
      ? before.key === after.key : before.render === after.render),
  })
  onMount(() => createEffect(() => {
    const { direct, render } = rendition()
    if (direct !== undefined || render === undefined) return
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
  }))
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
  return (
    <span ref={host} class={props.place === undefined ? 'dinkster-result-picture' : 'collection-image'}>
      <Show when={!failed() && (props.src !== undefined || props.render !== undefined)} fallback={props.fallback === undefined ? <ProductImageUnavailable /> : props.fallback}>
        <Show when={props.src ?? rendered()} fallback={<span
          class={props.place === 'collection' ? 'collection-thumb' : props.place === 'preview' ? 'asset-preview' : props.place === 'run' ? 'run-thumbnail' : props.place === 'tooltip' ? 'app-tooltip-picture' : ''}
          data-pending={props.place !== undefined} aria-hidden="true" />}>
          {(url) => <img
            class={props.place === 'collection' ? 'collection-thumb' : props.place === 'preview' ? 'asset-preview' : props.place === 'run' ? 'run-thumbnail' : props.place === 'tooltip' ? 'app-tooltip-picture' : ''}
            width={props.width}
            height={props.height}
            ref={(image) => createEffect(() => {
              image.style.width = props.placement?.width ?? ''
              image.style.height = props.placement?.height ?? ''
              image.style.left = props.placement?.left ?? ''
              image.style.top = props.placement?.top ?? ''
            })}
            data-fit={props.fit === true ? 'true' : undefined}
            data-checker={props.checker === true ? 'true' : undefined}
            data-pending={props.place !== undefined && props.place !== 'viewer' && props.place !== 'tooltip' && loaded() !== url()}
            data-ready={loaded() === url()}
            data-testid={props.place === 'run' ? 'run-thumbnail' : undefined}
            src={url()}
            alt={props.alt}
            draggable={props.draggable ?? false}
            loading={props.loading ?? 'lazy'}
            decoding="async"
            onLoad={(event) => {
              setLoaded(event.currentTarget.getAttribute('src') ?? undefined)
              props.onLoad?.(event)
            }}
            onError={() => { setFailed(true); props.onError?.() }}
          />}
        </Show>
      </Show>
    </span>
  )
}
