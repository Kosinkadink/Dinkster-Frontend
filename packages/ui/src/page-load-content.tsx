import { ProductScrollbar } from './scroll.js'
import {
  Show,
  children,
  createMemo,
  onCleanup,
  onMount,
  type JSX,
} from 'solid-js'
import { ProductButton } from './controls.js'
import { ProductLoading } from './layout.js'
import { ProductInlineProblem, ProductPanelMessage } from './messages.js'
import { createPageLoad, PageLoadError } from './page-load.js'
import { useProductStrings } from './strings.js'
import RotateCcw from 'lucide-solid/icons/rotate-ccw'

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
  read: () => Promise<T>
  loadingLabel: string
  arrival?: 'fade' | 'rise' | 'none'
  /** Keep later siblings fixed while an answer arrives; excess content scrolls. */
  reserve?: 'heading' | 'summary' | 'list' | undefined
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
  const strings = useProductStrings()
  const knownContent = children(() => props.known)
  const moreContent = children(() => props.more)
  const hasMore = () => props.page.value() !== undefined && !!moreContent()
  const Failure = () => (
    <Show when={props.feedback !== false && props.page.error()} keyed>
      {(error) => {
        const retry =
          !(error instanceof PageLoadError) || error.retryable
            ? () => {
                void props.page.load(props.read)
              }
            : undefined
        return props.presentation === 'inline' || props.reserve && (props.page.value() !== undefined || props.reserve === 'summary' || props.reserve === 'heading') ? (
          <ProductInlineProblem
            compact={props.presentation !== 'inline' && props.reserve !== 'summary' && props.reserve !== 'heading'}
            message={error.message}
            retryPresentation={props.presentation === 'inline' ? 'text' : undefined}
            onRetry={retry}
            retryDisabled={props.page.pending()}
          />
        ) : (
          <ProductPanelMessage
            tone="error"
            message={error.message}
            action={
              retry ? (
                <ProductButton
                  density="panel"
                  icon={RotateCcw}
                  disabled={props.page.pending()}
                  onClick={retry}
                >
                  {strings.tryAgain}
                </ProductButton>
              ) : undefined
            }
          />
        )
      }}
    </Show>
  )
  let host!: HTMLDivElement
  let known: HTMLDivElement | undefined
  let loading: HTMLDivElement | undefined
  let observer: ResizeObserver | undefined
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
    if (!known) return
    observer = new ResizeObserver(placeLoading)
    observer.observe(host)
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
        <Show when={knownContent()}>
          <div ref={known} class="dinkster-page-load-known">
            {knownContent()}
          </div>
        </Show>
        <Show when={props.feedback !== false && props.page.loading()}>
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
              <Show when={props.presentation === 'inline'} fallback={<ProductLoading label={props.loadingLabel} />}>
                <span class="dinkster-metadata" role="status">{props.loadingLabel}</span>
              </Show>
            </div>
          </div>
        </Show>
        <div class="dinkster-page-load-content">
          <Show when={!hasMore() && !props.reserve && props.presentation !== 'inline'}>
            <Failure />
          </Show>
          <ProductPageAnswer
            page={props.page}
            arrival={props.arrival ?? 'rise'}
          >
            {props.children}
          </ProductPageAnswer>
          <Show when={!hasMore() && (props.reserve || props.presentation === 'inline')}>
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
