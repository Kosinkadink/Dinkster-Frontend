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
import { ProductPanelMessage } from './messages.js'
import { createPageLoad, PageLoadError } from './page-load.js'
import { useProductStrings } from './strings.js'
import RotateCcw from 'lucide-solid/icons/rotate-ccw'

/** An additional region shares its main region's read, without duplicate feedback. */
export function ProductPageAnswer<T>(props: {
  page: ReturnType<typeof createPageLoad<T>>
  arrival?: 'fade' | 'rise' | 'none'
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
      <Show when={answer() !== undefined}>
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
    <Show when={answer()} keyed>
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
    <Show when={props.page.error()} keyed>
      {(error) => (
        <ProductPanelMessage
          tone="error"
          message={error.message}
          action={
            !(error instanceof PageLoadError) || error.retryable ? (
              <ProductButton
                density="panel"
                icon={RotateCcw}
                disabled={props.page.pending()}
                onClick={() => void props.page.load(props.read)}
              >
                {strings.tryAgain}
              </ProductButton>
            ) : undefined
          }
        />
      )}
    </Show>
  )
  let host!: HTMLDivElement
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
  })
  return (
    <><div
      ref={host}
      class="dinkster-page-load"
      data-arrival={props.arrival}
      data-known={knownContent() ? '' : undefined}
      inert={props.inert}
      aria-busy={props.page.pending()}
    >
      <Show when={knownContent()}>
        <div class="dinkster-page-load-known">
          {knownContent()}
        </div>
      </Show>
      <div class="dinkster-page-load-content">
        <Show when={props.page.loading()}>
          <div class="dinkster-page-load-loading">
            <ProductLoading label={props.loadingLabel} />
          </div>
        </Show>
        <ProductPageAnswer page={props.page} arrival={props.arrival ?? 'rise'}>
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
    </div><ProductScrollbar /></>
  )
}
