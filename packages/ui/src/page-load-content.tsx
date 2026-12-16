import { ProductScrollbar } from './scroll.js'
import {
  Show,
  children,
  createEffect,
  createMemo,
  onCleanup,
  onMount,
  type JSX,
} from 'solid-js'
import { ProductRetryButton } from './controls.js'
import { ProductLoading } from './layout.js'
import { ProductInlineProblem, ProductPanelMessage } from './messages.js'
import {
  createPageLoad,
  PageLoadError,
  type PageRead,
  type PageReadKey,
} from './page-load.js'

const listHeights = new WeakMap<object, Map<string, Map<number, number>>>()

/** A kept list reports refresh failure beside its existing heading. */
export function ProductPageRefreshProblem<T>(props: {
  page: ReturnType<typeof createPageLoad<T>>
  read: PageRead<T>
  message: string
}) {
  return (
    <Show when={props.page.value() !== undefined && props.page.error()}>
      {(error) => (
        <ProductInlineProblem
          message={props.message}
          retryPresentation="text"
          onRetry={
            !(error() instanceof PageLoadError) || (error() as PageLoadError).retryable
              ? () => {
                  return props.page.load(props.read)
                }
              : undefined
          }
          retryPending={props.page.pending()}
        />
      )}
    </Show>
  )
}

/** An additional region shares its main region's read, without duplicate feedback. */
export function ProductPageAnswer<T>(props: {
  page: ReturnType<typeof createPageLoad<T>>
  arrival?: 'fade' | 'rise' | 'none'
  fallback?: JSX.Element
  children: JSX.Element | ((value: T) => JSX.Element)
}) {
  const content = props.children
  const value = createMemo(() => props.page.value())
  const answer = createMemo(() => {
    const current = value()
    return current === undefined ? undefined : { value: current }
  })
  // Solid JSX can be a zero-argument accessor rather than a value renderer.
  if (typeof content !== 'function' || content.length === 0) {
    return (
      <Show when={answer() !== undefined} fallback={props.fallback}>
        <div
          class="dinkster-page-load-answer"
          data-arrival={props.page.kept() ? 'none' : (props.arrival ?? 'rise')}
        >
          {content as JSX.Element}
        </div>
      </Show>
    )
  }
  return (
    <Show when={answer()} keyed fallback={props.fallback}>
      {(result) => (
        <div
          class="dinkster-page-load-answer"
          data-arrival={props.page.kept() ? 'none' : (props.arrival ?? 'rise')}
        >
          {content(result.value)}
        </div>
      )}
    </Show>
  )
}

export function ProductPageLoad<T>(props: {
  page: ReturnType<typeof createPageLoad<T>>
  read: PageRead<T>
  loadingLabel: string
  /** Host-owned failures resolve their explanation at the rendering boundary. */
  failure?: { readonly message: string; readonly retryable: boolean; readonly detail?: string | undefined } | undefined
  loadingPlacement?: 'center' | 'start'
  arrival?: 'fade' | 'rise' | 'none'
  /** Reserve only when known content follows. Lists take their real height on answer. */
  reserve?: 'heading' | 'summary' | 'list' | undefined
  /** Distinguish lists sharing a read; defaults to the retained read's scope. */
  reserveKey?: PageReadKey
  /** Hidden representative rows size a list's first visit at its current width. */
  initialReservation?: JSX.Element
  /** A section fills normal page flow with quiet, left-aligned read feedback. */
  presentation?: 'inline'
  /** Another place for the same read owns its pending and failure feedback. */
  feedback?: boolean
  /** Retained content stays visually unchanged but cannot be activated. */
  inert?: boolean
  /** Known headings and facts stay mounted outside the arriving answer. */
  known?: JSX.Element
  /** Pagination is replaced by its failure below the retained answer. */
  more?: JSX.Element
  children: JSX.Element | ((value: T) => JSX.Element)
}) {
  const knownContent = children(() => props.known)
  const moreContent = children(() => props.more)
  const hasMore = () => props.page.value() !== undefined && !!moreContent()
  const Failure = () => (
    <Show when={props.feedback !== false && props.page.error()}>
      {(error) => {
        const retryable = () => props.failure?.retryable ?? (!(error() instanceof PageLoadError) || (error() as PageLoadError).retryable)
        const retry = () => props.page.load(props.read)
        return props.presentation === 'inline' || props.reserve ? (
          <ProductInlineProblem
            compact={false}
            message={props.failure?.message ?? error().message}
            detail={props.failure?.detail}
            retryPresentation={
              props.presentation === 'inline' || props.reserve === 'list'
                ? 'text'
                : undefined
            }
            onRetry={retryable() ? retry : undefined}
            retryPending={props.page.pending()}
          />
        ) : (
          <ProductPanelMessage
            tone="error"
            message={props.failure?.message ?? error().message}
            detail={props.failure?.detail}
            action={
              retryable() ? (
                <ProductRetryButton
                  pending={props.page.pending()}
                  onClick={retry}
                />
              ) : undefined
            }
          />
        )
      }}
    </Show>
  )
  let host!: HTMLDivElement
  let content!: HTMLDivElement
  let sizing: HTMLDivElement | undefined
  let known: HTMLDivElement | undefined
  let loading: HTMLDivElement | undefined
  let observer: ResizeObserver | undefined
  const scope = () => props.reserveKey ?? props.read.retained
  const sizeList = () => {
    if (!host || props.reserve !== 'list') return
    const key = scope()
    let widths: Map<number, number> | undefined
    if (key) {
      let sizes = listHeights.get(key.owner)
      if (!sizes) listHeights.set(key.owner, (sizes = new Map()))
      widths = sizes.get(key.key)
      if (!widths) sizes.set(key.key, (widths = new Map()))
    }
    const width = host.clientWidth
    const answered = props.page.value() !== undefined
    const remembered = widths?.get(width)
    if (sizing) sizing.hidden = answered || remembered !== undefined
    const reserved = remembered ?? sizing?.getBoundingClientRect().height
    host.style.height = answered
      ? 'auto'
      : reserved === undefined
        ? ''
        : `${Math.max(reserved, content.getBoundingClientRect().height)}px`
    if (answered && !props.page.pending() && !props.page.error()) {
      widths?.set(width, content.getBoundingClientRect().height)
    }
  }
  createEffect(() => {
    scope()
    props.page.value()
    props.page.pending()
    props.page.error()
    sizeList()
  })
  const placeLoading = () => {
    if (!host || !known || !loading) return
    const padding = getComputedStyle(host)
    const contentTop = parseFloat(padding.paddingTop)
    const contentBottom = host.clientHeight - parseFloat(padding.paddingBottom)
    const bottom = known.offsetTop + known.offsetHeight
    const top =
      bottom + loading.offsetHeight / 2 > (contentTop + contentBottom) / 2
        ? bottom
        : contentTop
    const region = loading.parentElement!
    region.style.top = `${top}px`
    region.style.bottom = padding.paddingBottom
    region.style.left = padding.paddingLeft
    region.style.right = padding.paddingRight
  }
  onMount(() => {
    const guard = (event: Event) => {
      if (!props.inert) return
      event.preventDefault()
      event.stopImmediatePropagation()
    }
    const events = ['click', 'keydown', 'submit']
    for (const event of events) host.addEventListener(event, guard, true)
    onCleanup(() => {
      for (const event of events) host.removeEventListener(event, guard, true)
    })
    observer = new ResizeObserver(() => {
      placeLoading()
      sizeList()
    })
    observer.observe(host)
    observer.observe(content)
    if (sizing) observer.observe(sizing)
    sizeList()
    if (known) observer.observe(known)
    if (loading) observer.observe(loading)
  })
  onCleanup(() => observer?.disconnect())
  return (
    <>
      <div
        ref={host}
        class="dinkster-page-load"
        data-arrival={props.arrival}
        data-known={knownContent() ? '' : undefined}
        data-reserve={props.reserve}
        data-presentation={props.presentation}
        inert={props.inert}
        aria-busy={props.page.pending()}
      >
        <Show
          when={
            props.page.value() === undefined
              ? props.initialReservation
              : undefined
          }
        >
          {(reservation) => (
            <div
              ref={(element) => {
                sizing = element
                observer?.observe(element)
                onCleanup(() => {
                  observer?.unobserve(element)
                  sizing = undefined
                })
              }}
              class="dinkster-page-load-sizing"
              aria-hidden="true"
              inert
            >
              {reservation()}
            </div>
          )}
        </Show>
        <Show when={knownContent()}>
          <div ref={known} class="dinkster-page-load-known">
            {knownContent()}
          </div>
        </Show>
        <Show
          when={
            props.loadingPlacement !== 'start' &&
            props.feedback !== false &&
            props.page.loading()
          }
        >
          <div class="dinkster-page-load-loading">
            <div
              ref={(element) => {
                if (loading) observer?.unobserve(loading)
                loading = element
                observer?.observe(element)
                onCleanup(() => {
                  observer?.unobserve(element)
                  loading = undefined
                })
              }}
            >
              <ProductLoading label={props.loadingLabel} />
            </div>
          </div>
        </Show>
        <div ref={content} class="dinkster-page-load-content">
          <Show
            when={
              props.loadingPlacement === 'start' &&
              props.feedback !== false &&
              props.page.loading()
            }
          >
            <div class="dinkster-page-load-loading" data-placement="start">
              <ProductLoading label={props.loadingLabel} />
            </div>
          </Show>
          <ProductPageAnswer
            page={props.page}
            arrival={props.arrival ?? 'rise'}
          >
            {props.children}
          </ProductPageAnswer>
          <Show when={!hasMore()}>
            <Failure />
          </Show>
          <Show when={hasMore()}>
            <Show when={!props.page.error()} fallback={<Failure />}>
              {moreContent()}
            </Show>
          </Show>
        </div>
      </div>
      <ProductScrollbar />
    </>
  )
}
