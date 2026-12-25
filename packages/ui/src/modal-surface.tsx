import { onCleanup, onMount, Show, type JSX } from 'solid-js'
import X from 'lucide-solid/icons/x'
import { formatProductString, useProductStrings } from './strings.js'

/**
 * Focus a control that mounts after its ModalSurface opened, unless the user
 * already moved focus. Native autofocus applies only when the dialog opens.
 */
export function focusOnArrival(control: HTMLElement): void {
  queueMicrotask(() => {
    const active = document.activeElement
    if (active === document.body || active === control.closest('dialog')) control.focus()
  })
}

/**
 * Product modal primitive. Native showModal supplies focus containment,
 * Escape handling, background inertness, and opener-focus restoration.
 */
export function ProductModalSurface(props: {
  readonly title: string
  readonly ariaLabel?: string
  readonly describedBy?: string
  readonly modalId: string
  readonly testId?: string
  readonly closeLabel?: string
  readonly dismissBlocked?: boolean
  readonly ref?: (element: HTMLDialogElement) => void
  readonly onRequestClose: () => void
  readonly onBackdropPointerDown?: (event: PointerEvent) => void
  readonly onKeyDown?: JSX.EventHandler<HTMLDialogElement, KeyboardEvent>
  readonly headerActions?: JSX.Element
  /** The body draws its own top row and close button. */
  readonly bare?: boolean
  /** Open with the dialog itself focused because its first control arrives later; see focusOnArrival. */
  readonly focusArrives?: boolean
  readonly children: JSX.Element
}) {
  const strings = useProductStrings()
  let dialogEl!: HTMLDialogElement
  let closeRequested = false
  onMount(() => {
    dialogEl.showModal()
    if (props.focusArrives) dialogEl.focus()
  })
  onCleanup(() => {
    // Native close dispatches a close event. Retiring this instance must not
    // route that event through its stale callback after a successor mounts.
    closeRequested = true
    if (dialogEl.open) dialogEl.close()
  })

  const requestClose = (): boolean => {
    if (!props.dismissBlocked && !closeRequested) {
      closeRequested = true
      props.onRequestClose()
      return true
    }
    return false
  }

  return (
    <dialog
      class="modal-surface"
      ref={(element) => { dialogEl = element; props.ref?.(element) }}
      aria-modal="true"
      aria-label={props.ariaLabel ?? props.title}
      aria-describedby={props.describedBy}
      data-modal={props.modalId}
      data-testid={props.testId ?? 'modal-surface'}
      tabIndex={props.focusArrives ? -1 : undefined}
      onKeyDown={props.onKeyDown}
      onClose={requestClose}
      onCancel={(event) => {
        if (props.dismissBlocked) event.preventDefault()
        // Let native Escape close and restore focus, then retire state before
        // another activation. The close event may wait until a later frame.
        else queueMicrotask(requestClose)
      }}
      onPointerDown={(event) => {
        if (event.target !== dialogEl) return
        const rect = dialogEl.getBoundingClientRect()
        if (
          event.clientX < rect.left || event.clientX > rect.right ||
          event.clientY < rect.top || event.clientY > rect.bottom
        ) {
          event.preventDefault()
          const handoff = event.isTrusted && event.button === 0 && event.target === dialogEl
          if (requestClose() && handoff) props.onBackdropPointerDown?.(event)
        }
      }}
    >
      <Show when={!props.bare}><header class="dock-header">
        <span class="dock-title">{props.title}</span>
        {props.headerActions}
        <button
          class="dock-close"
          data-testid="modal-close"
          aria-label={props.closeLabel ?? formatProductString(strings.closeNamed, { title: props.title })}
          disabled={props.dismissBlocked}
          onClick={requestClose}
        >
          <X aria-hidden="true" size="1em" stroke-width={2} />
        </button>
      </header></Show>
      <div class="modal-content">{props.children}</div>
    </dialog>
  )
}
