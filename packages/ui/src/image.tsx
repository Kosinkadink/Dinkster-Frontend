import { createEffect, createMemo, createSignal, onCleanup, onMount, Show, type JSX } from 'solid-js'
import { imageDimensions, paintContainedImage, type PreviewRect } from '@dinkster/canvas'
import Image from 'lucide-solid/icons/image'
import { ProductIcon } from './controls.js'
import { useProductStrings } from './strings.js'

const visibilityTargets = new Map<Element, Set<(visible: boolean) => void>>()
let visibilityObserver: IntersectionObserver | undefined

export function ProductImageUnavailable() {
  const strings = useProductStrings()
  return (
    <span
      class="dinkster-image-unavailable"
      role="img"
      aria-label={strings.imageUnavailable}
    >
      <ProductIcon icon={Image} />
    </span>
  )
}

export function ProductImage(props: {
  readonly src: string | undefined
  readonly alt: string
  readonly testId?: string | undefined
  readonly image?: CanvasImageSource | undefined
  readonly sourceBox?: PreviewRect | undefined
  /** Refreshes decoded video pixels after seeking or presenting a frame. */
  readonly frame?: number | undefined
  readonly video?: {
    readonly ref?: (element: HTMLVideoElement) => void
    readonly poster?: string | undefined
    readonly loop?: boolean
    readonly muted?: boolean
    readonly preload?: 'none' | 'metadata' | 'auto'
    readonly onLoadedMetadata?: JSX.EventHandler<HTMLVideoElement, Event>
    readonly onTimeUpdate?: () => void
    readonly onPlay?: () => void
    readonly onPause?: () => void
  } | undefined
  readonly render?: ((signal?: AbortSignal) => Promise<string>) | undefined
  readonly sourceKey?: string | undefined
  readonly place?: 'collection' | 'preview' | 'run' | 'viewer' | 'tooltip' | 'app' | 'editor'
  readonly width?: number | undefined
  readonly height?: number | undefined
  readonly fit?: boolean | undefined
  readonly checker?: boolean | undefined
  readonly placement?: { readonly width: string; readonly height: string; readonly left: string; readonly top: string } | undefined
  readonly fallback?: JSX.Element
  readonly loading?: 'lazy' | 'eager'
  readonly draggable?: boolean
  readonly dragSource?: string | undefined
  readonly onError?: (() => void) | undefined
  readonly onLoad?: JSX.EventHandler<HTMLImageElement, Event>
}) {
  let host!: HTMLSpanElement
  const [visible, setVisible] = createSignal(props.loading === 'eager')
  const [failed, setFailed] = createSignal(false)
  const [rendered, setRendered] = createSignal<string>()
  const [loaded, setLoaded] = createSignal<string>()
  const rendition = createMemo(() => ({ direct: props.src, key: props.sourceKey, render: props.render, video: props.video !== undefined }), undefined, {
    equals: (before, after) => before.direct === after.direct && before.video === after.video && (before.key !== undefined && after.key !== undefined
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
      <Show when={props.image} fallback={
      <Show when={!failed() && (props.src !== undefined || props.render !== undefined)} fallback={props.fallback === undefined ? <ProductImageUnavailable /> : props.fallback}>
        <Show when={props.src ?? rendered()} fallback={<span
          class={props.place === 'collection' ? 'collection-thumb' : props.place === 'preview' ? 'asset-preview' : props.place === 'run' ? 'run-thumbnail' : props.place === 'tooltip' ? 'app-tooltip-picture' : ''}
          data-pending={props.place !== undefined} aria-hidden="true" />}>
          {(url) => <Show when={props.video} fallback={<img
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
            data-testid={props.testId ?? (props.place === 'run' ? 'run-thumbnail' : undefined)}
            src={url()}
            alt={props.alt}
            draggable={props.draggable ?? false}
            onDragStart={(event) => {
              if (!props.dragSource || !event.dataTransfer) return
              const original = new URL(props.dragSource, document.baseURI).href
              event.dataTransfer.clearData()
              event.dataTransfer.setData('text/uri-list', original)
              event.dataTransfer.setData('text/plain', original)
            }}
            loading={props.loading ?? 'lazy'}
            decoding="async"
            onLoad={(event) => {
              setLoaded(event.currentTarget.getAttribute('src') ?? undefined)
              props.onLoad?.(event)
            }}
            onError={() => { setFailed(true); props.onError?.() }}
          />}>
            {(video) => <video src={url()}
              class={props.place === 'run' ? 'run-thumbnail' : ''}
              ref={(element) => video().ref?.(element)}
              poster={video().poster} loop={video().loop} muted={video().muted}
              playsinline preload={video().preload ?? 'metadata'}
              aria-label={props.alt || undefined} aria-hidden={props.alt === '' ? true : undefined}
              data-testid={props.testId ?? (props.place === 'run' ? 'run-thumbnail' : undefined)}
              data-ready={loaded() === url()}
              onLoadedMetadata={video().onLoadedMetadata}
              onTimeUpdate={video().onTimeUpdate} onPlay={video().onPlay} onPause={video().onPause}
              onLoadedData={() => setLoaded(url())}
              onError={() => { setFailed(true); props.onError?.() }} />}
          </Show>}
        </Show>
      </Show>
      }>{(image) => <canvas class={props.place === 'app' ? 'app-preview-image' : ''}
        role={props.alt ? 'img' : undefined} aria-label={props.alt || undefined} aria-hidden={props.alt === '' ? true : undefined}
        data-testid={props.place === 'app' ? 'app-preview-image' : undefined}
        data-checker={props.checker === true ? 'true' : undefined}
        ref={(canvas) => {
          // Firefox resolves styles when creating a context on a mounted canvas.
          const context = canvas.getContext('2d')
          createEffect(() => {
            props.frame
            const pixels = image(), box = props.sourceBox
            const dimensions = box ?? imageDimensions(pixels)
            const width = Math.max(1, Math.round(props.width ?? dimensions.width))
            const height = Math.max(1, Math.round(props.height ?? dimensions.height))
            if (!(pixels instanceof HTMLVideoElement) || canvas.width !== width || canvas.height !== height) {
              canvas.width = width; canvas.height = height
            } else context?.clearRect(0, 0, width, height)
            canvas.style.maxWidth = props.place === 'app' ? `${560 * width / height}px` : ''
            if (context === null) return
            try {
              paintContainedImage(context, pixels, { x: 0, y: 0, width, height }, box)
            } catch {
              // A detached bitmap is replaced on the next preview refresh.
            }
          })
        }} />}</Show>
    </span>
  )
}
