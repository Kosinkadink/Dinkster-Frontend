import { For, Show, createEffect, createMemo, createSignal, createUniqueId, onCleanup, onMount, splitProps, untrack, type JSX } from 'solid-js'
import type { LucideIcon } from 'lucide-solid'
import Ban from 'lucide-solid/icons/ban'
import Check from 'lucide-solid/icons/check'
import CircleAlert from 'lucide-solid/icons/circle-alert'
import Info from 'lucide-solid/icons/info'
import TriangleAlert from 'lucide-solid/icons/triangle-alert'
import X from 'lucide-solid/icons/x'
import {
  ProductButton,
  ProductFieldError,
  ProductIcon,
  ProductIconButton,
  ProductRetryButton,
  type ProductFill,
  type ProductRole,
} from './controls.js'
import rules from '@dinkster/branding/rules' with { type: 'json' }
import { formatProductString, useProductStrings } from './strings.js'
import { ProductScrollbar } from './scroll.js'
import ChevronDown from 'lucide-solid/icons/chevron-down'
import ChevronUp from 'lucide-solid/icons/chevron-up'
import ListX from 'lucide-solid/icons/list-x'
import { createMessageLayout } from './message-layout.js'
import { visibleAnchor } from './anchor-visibility.js'

/** Failed presses use the pointer notice without taking space from the button's row. */
export function createActionFailure() {
  const [failure, setFailure] = createSignal<{ anchor: HTMLElement; message: string }>()
  const clear = () => setFailure(undefined)
  const Notice = () => <Show when={failure()} keyed>{(current) => {
    let element!: HTMLDivElement
    const position = () => {
      const visible = visibleAnchor(current.anchor)
      if (!visible) { clear(); return false }
      const anchor = visible.rect
      const box = element.getBoundingClientRect()
      const above = window.innerHeight - anchor.bottom < box.height + 20 && anchor.top > window.innerHeight - anchor.bottom
      const left = Math.max(12, Math.min(anchor.left + anchor.width / 2 - box.width / 2, window.innerWidth - box.width - 12))
      element.style.left = `${left}px`
      element.style.top = `${Math.max(12, Math.min(above ? anchor.top - box.height - 8 : anchor.bottom + 8, window.innerHeight - box.height - 12))}px`
      element.style.setProperty('--dinkster-refusal-anchor-x', `${Math.max(12, Math.min(anchor.left + anchor.width / 2 - left, box.width - 12))}px`)
      element.dataset['above'] = String(above)
      return true
    }
    onMount(() => {
      element.showPopover()
      if (!position()) return
      const outside = (event: PointerEvent) => { if (!element.contains(event.target as Node)) clear() }
      const escape = (event: KeyboardEvent) => { if (event.key === 'Escape') clear() }
      const timer = setTimeout(clear, 4_000)
      const resize = new ResizeObserver(position)
      resize.observe(current.anchor)
      const heading = current.anchor.parentElement!
      resize.observe(heading)
      const changes = new MutationObserver(position)
      changes.observe(heading, { attributes: true, childList: true })
      window.addEventListener('pointerdown', outside, true)
      window.addEventListener('keydown', escape)
      window.addEventListener('resize', position)
      window.addEventListener('scroll', position, true)
      onCleanup(() => {
        clearTimeout(timer)
        resize.disconnect()
        changes.disconnect()
        window.removeEventListener('pointerdown', outside, true)
        window.removeEventListener('keydown', escape)
        window.removeEventListener('resize', position)
        window.removeEventListener('scroll', position, true)
      })
    })
    return <ProductRefusal ref={element} popover="manual" data-action-failure="" onDismiss={clear}>{current.message}</ProductRefusal>
  }}</Show>
  return { show: (anchor: HTMLElement, message: string) => setFailure({ anchor, message }), clear, visible: () => failure() !== undefined, Notice }
}

/** A document-free editor surface; document controls belong to the mounted editor, not this view. */
export function ProductNoDocument(props: {
  title: string
  actions: JSX.Element
  hint: string
  recentTitle: string
  recent?: JSX.Element
}) {
  return <div class="dinkster-no-document" data-testid="no-document">
    <div class="dinkster-no-document-content">
      <h2>{props.title}</h2>
      <div class="dinkster-no-document-actions">{props.actions}</div>
      <p class="dinkster-description">{props.hint}</p>
      <Show when={props.recent}>
        <section class="dinkster-no-document-recent" aria-label={props.recentTitle}>
          <h3>{props.recentTitle}</h3>
          {props.recent}
        </section>
      </Show>
    </div>
  </div>
}

/** The quiet centered hint on an empty canvas: one line, then "or" and one small action. */
export function ProductCanvasHint(props: {
  hint: string
  or: string
  action?: { icon: LucideIcon; label: string; onClick: () => void } | undefined
  testId?: string | undefined
}) {
  return <div class="dinkster-canvas-hint" data-testid={props.testId}>
    <span>{props.hint}</span>
    <Show when={props.action}>{(action) => <span>{props.or}{' '}
      <ProductButton density="panel" icon={action().icon} onClick={() => action().onClick()}>{action().label}</ProductButton>
    </span>}</Show>
  </div>
}

/** The ordinary pointer refusal; the caller owns placement and lifetime. */
export function ProductRefusal(props: Omit<JSX.HTMLAttributes<HTMLDivElement>, 'class' | 'className' | 'title'> & {
  onDismiss?: () => void
  compact?: boolean
  balanced?: boolean
  messageMaxHeight?: number
  action?: JSX.Element
}) {
  const strings = useProductStrings()
  const [local, attributes] = splitProps(props, ['children', 'onDismiss', 'compact', 'balanced', 'messageMaxHeight', 'action', 'ref'])
  let element!: HTMLDivElement
  let copy!: HTMLSpanElement
  createEffect(() => { copy.style.maxHeight = local.messageMaxHeight === undefined ? '' : `${local.messageMaxHeight}px` })
  onMount(() => { if (attributes.popover === 'manual') element.showPopover() })
  return <div {...attributes} ref={(node) => {
    element = node
    ;(local.ref as ((element: HTMLDivElement) => void) | undefined)?.(node)
  }} class="dinkster-refusal" role={attributes.role ?? 'alert'}
    data-compact={local.compact ? '' : undefined} data-balanced={local.balanced ? '' : undefined}
    data-action={local.action ? '' : undefined}>
    <span ref={copy}><Show when={!local.compact}><ProductIcon icon={Ban} /></Show>{local.children}</span>
    <ProductScrollbar target={() => copy} />
    {local.action}
    <Show when={local.onDismiss}>{(dismiss) => <ProductIconButton icon={X} label={strings.dismissRefusal} onClick={dismiss()} />}</Show>
  </div>
}

/**
 * A pointing box with actions. Escape or an outside press dismisses it.
 * An anchor places it automatically; pointer callers own their coordinates.
 */
export function ProductPointerChoice(props: Omit<JSX.HTMLAttributes<HTMLDivElement>, 'class' | 'className' | 'title' | 'children'> & {
  message: JSX.Element
  actions?: readonly { readonly label: string; readonly icon: LucideIcon; readonly onSelect: () => void }[]
  action?: JSX.Element
  anchor?: HTMLElement
  onDismiss: () => void
}) {
  const [local, attributes] = splitProps(props, ['message', 'actions', 'action', 'anchor', 'onDismiss', 'ref'])
  const id = createUniqueId()
  let element!: HTMLDivElement
  let message!: HTMLSpanElement
  onMount(() => {
    if (local.anchor) {
      element.showPopover()
      const position = () => {
        const visible = visibleAnchor(local.anchor!)
        if (!visible) { local.onDismiss(); return }
        const anchor = visible.rect
        const zoom = element.currentCSSZoom || 1
        element.style.maxWidth = `min(var(--dinkster-canvas-attached-max-width), ${window.innerWidth / zoom - 24}px)`
        element.style.maxHeight = `${window.innerHeight / zoom - 24}px`
        const box = element.getBoundingClientRect()
        const above = window.innerHeight - anchor.bottom < box.height + 20 && anchor.top > window.innerHeight - anchor.bottom
        const left = Math.max(12, Math.min(anchor.left, window.innerWidth - box.width - 12))
        element.style.left = `${left / zoom}px`
        element.style.top = `${Math.max(12, Math.min(above ? anchor.top - box.height - 8 : anchor.bottom + 8, window.innerHeight - box.height - 12)) / zoom}px`
        element.style.setProperty('--dinkster-refusal-anchor-x', `${Math.max(12, Math.min(anchor.left + anchor.width / 2 - left, box.width - 12)) / zoom}px`)
        element.dataset['above'] = String(above)
      }
      position()
      const resize = new ResizeObserver(position)
      resize.observe(element)
      resize.observe(local.anchor)
      window.addEventListener('resize', position)
      window.addEventListener('scroll', position, true)
      onCleanup(() => {
        resize.disconnect()
        window.removeEventListener('resize', position)
        window.removeEventListener('scroll', position, true)
      })
    }
    const press = (event: PointerEvent) => {
      if (!element.contains(event.target as Node) && !local.anchor?.contains(event.target as Node)) local.onDismiss()
    }
    const key = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || element.querySelector('.dinkster-pointer-choice')) return
      event.preventDefault()
      event.stopPropagation()
      local.onDismiss()
      local.anchor?.focus({ preventScroll: true })
    }
    document.addEventListener('pointerdown', press, true)
    document.addEventListener('keydown', key, true)
    element.querySelector<HTMLButtonElement>('button')?.focus()
    onCleanup(() => {
      document.removeEventListener('pointerdown', press, true)
      document.removeEventListener('keydown', key, true)
    })
  })
  return <div {...attributes} ref={(node) => {
    element = node
    ;(local.ref as ((element: HTMLDivElement) => void) | undefined)?.(node)
  }} class="dinkster-pointer-choice" popover={local.anchor ? 'manual' : attributes.popover}
    data-anchored={local.anchor ? '' : undefined} role={attributes.role ?? 'dialog'}
    aria-labelledby={attributes['aria-labelledby'] ?? (attributes['aria-label'] ? undefined : id)}>
    <span ref={message} class="dinkster-pointer-choice-message" id={id}>{local.message}</span>
    <Show when={local.anchor}><ProductScrollbar target={() => message} /></Show>
    <span class="dinkster-pointer-choice-actions">
      <For each={local.actions}>{(action) => <ProductButton icon={action.icon} onClick={() => action.onSelect()}>{action.label}</ProductButton>}</For>
      {local.action}
    </span>
  </div>
}

export function ProductPanelMessage(props: {
  message: JSX.Element
  detail?: JSX.Element
  tone?: 'empty' | 'info' | 'warning' | 'error' | 'loading' | undefined
  action?: JSX.Element
  testId?: string | undefined
}) {
  let element!: HTMLDivElement
  createMessageLayout(() => element)
  return <div ref={element} class="dinkster-panel-message"
    data-kind={props.tone} data-testid={props.testId}
    aria-live={props.tone === 'loading' ? 'polite' : undefined}
    role={props.tone === 'error' ? 'alert' : 'status'}>
    <Show when={props.tone === 'info' || props.tone === 'warning' || props.tone === 'error'}>
      <ProductIcon icon={props.tone === 'info' ? Info : props.tone === 'error' ? CircleAlert : TriangleAlert} />
    </Show>
    <span class="dinkster-panel-message-copy" data-message-copy>{props.message}<Show when={props.detail}><span class="dinkster-message-detail">{props.detail}</span></Show></span>
    <Show when={props.action}>{' '}<span class="dinkster-message-actions" data-message-actions>{props.action}</span></Show>
  </div>
}

/**
 * A failed late answer, shown in the place its value belongs: an error icon, a
 * few words and an optional small Try again button. It is one text line tall,
 * so it moves nothing around it. An undefined message keeps its place without
 * exposing an error or retry control.
 */
export function ProductInlineProblem(props: {
  message: string | undefined
  detail?: string | undefined
  compact?: boolean
  retryPresentation?: 'text' | 'icon' | undefined
  onRetry?: (() => unknown) | undefined
  retryDisabled?: boolean
  retryPending?: boolean | undefined
}) {
  return (
    <span class="dinkster-inline-problem" role={props.message ? 'alert' : undefined}
      aria-hidden={props.message ? undefined : true} data-empty={props.message ? undefined : ''}
      data-tooltip-label={props.compact ? props.message : undefined} data-tooltip-detail={props.compact ? props.detail : undefined}>
      <ProductIcon icon={CircleAlert} />
      <span class={props.compact ? 'dinkster-visually-hidden' : ''} data-tooltip-label={props.message} data-tooltip-detail={props.detail} data-tooltip-visible-label>{props.message}</span>
      <Show when={props.onRetry}>
        {(retry) => <ProductRetryButton iconOnly={props.retryPresentation === 'icon'}
          disabled={props.retryDisabled} pending={props.retryPending} onClick={() => retry()()} />}
      </Show>
    </span>
  )
}

export function ProductNotice(props: {
  children: JSX.Element
  tone?: 'info' | 'warning' | 'error' | 'status'
  detail?: JSX.Element
  action?: JSX.Element
  testId?: string
  onDismiss?: (() => void) | undefined
  dismissLabel?: string
}) {
  const strings = useProductStrings()
  let element!: HTMLDivElement
  createMessageLayout(() => element)
  return (
    <div ref={element} class="dinkster-message" data-kind={props.tone ?? 'info'} data-action={props.action || props.onDismiss ? '' : undefined}
      data-testid={props.testId} role={props.tone === 'error' ? 'alert' : props.tone === 'status' ? 'status' : 'note'}
      aria-live={props.tone === 'status' ? 'polite' : undefined}>
      <Show when={props.tone !== 'status'}>
        <ProductIcon icon={props.tone === 'error' ? CircleAlert : props.tone === 'warning' ? TriangleAlert : Info} />
      </Show>
      <span class="dinkster-message-copy" data-message-copy><span data-message-heading={props.detail ? '' : undefined}>{props.children}</span><Show when={props.detail}><span class="dinkster-message-detail">{props.detail}</span></Show></span>
      <Show when={props.action || props.onDismiss}>{' '}<span class="dinkster-message-actions" data-message-actions>
        {props.action}
        <Show when={props.onDismiss}>{(dismiss) => <ProductIconButton icon={X} label={props.dismissLabel ?? strings.dismissError} onClick={dismiss()} />}</Show>
      </span></Show>
    </div>
  )
}

export function ProductRecoveryNotice(props: {
  message: string
  action?: { readonly label: string; readonly icon?: LucideIcon | undefined; readonly onSelect: () => void; readonly pending?: boolean }
  error?: string
}) {
  let element!: HTMLDivElement
  createMessageLayout(() => element)
  return <div ref={element} class="dinkster-message" data-recovery role="note">
    <ProductIcon icon={Info} />
    <span data-message-copy>{props.message}</span>
    <Show when={props.action}>{(action) => <span class="dinkster-message-actions" data-message-actions>
      <ProductButton icon={action().icon} pending={action().pending === true} onClick={() => action().onSelect()}>{action().label}</ProductButton>
    </span>}</Show>
    <Show when={props.error}>{(error) => <ProductFieldError>{error()}</ProductFieldError>}</Show>
  </div>
}

export function ProductProgress(props: Omit<JSX.HTMLAttributes<HTMLDivElement>, 'children' | 'role' | 'aria-label' | 'class' | 'className'> & { label: string; value?: number | undefined }) {
  const [local, attributes] = splitProps(props, ['label', 'value'])
  return (
    <div
      {...attributes}
      class="dinkster-product-progress"
      role="progressbar"
      aria-label={local.label}
      aria-valuemin={0}
      aria-valuemax={1}
      aria-valuenow={local.value}
      data-indeterminate={local.value === undefined ? '' : undefined}
    >
      <svg viewBox="0 0 100 1" preserveAspectRatio="none" aria-hidden="true">
        <rect width={local.value === undefined ? 100 : local.value * 100} height="1" />
      </svg>
    </div>
  )
}

export function ProductErrorBanner(props: {
  children: JSX.Element
  action?: JSX.Element
  onDismiss?: (() => void) | undefined
}) {
  return <ProductNotice tone="error" action={props.action} onDismiss={props.onDismiss}>{props.children}</ProductNotice>
}

export interface ProductToastNotification {
  readonly message: string
  readonly detail?: string
  /** Put the detail on its own line under the message, for a detail known to be long. */
  readonly detailBelow?: boolean
  readonly tone?: 'success' | 'info' | 'error'
  readonly subject?: { readonly icon: LucideIcon; readonly name: string }
  readonly action?: { readonly label: string; readonly icon: LucideIcon; readonly onSelect: () => void; readonly pending?: boolean; readonly retain?: boolean }
  /** Persistent notices have no deadline or draining line. */
  readonly persistent?: boolean
}

/** Keep the live region mounted; a new notification object announces even repeated text. */
export function ProductToast(props: {
  notification: ProductToastNotification | undefined
  onDismiss: () => void
}) {
  return (
    <div class="dinkster-toast" role="status">
      <Show when={props.notification} keyed>
        {(notification) => (
          <ToastMessage notification={notification} onDismiss={props.onDismiss} />
        )}
      </Show>
    </div>
  )
}

export interface ProductToastItem extends ProductToastNotification {
  readonly id: string
}

/** Arrival order runs down toward the corner. Persistent notices take priority over timed ones when folded. */
export function ProductToastStack(props: {
  notifications: readonly ProductToastItem[]
  onDismiss: (id: string) => void
  /** The adjusted notice stays below the ordinary toast list. */
  adjusted?: JSX.Element
  onDismissAdjusted?: () => void
  placement?: 'page' | 'canvas'
}) {
  const strings = useProductStrings()
  const [expanded, setExpanded] = createSignal(false)
  const [clearing, setClearing] = createSignal(false)
  const [clearSnapshot, setClearSnapshot] = createSignal<readonly ProductToastItem[]>()
  const items = () => clearSnapshot() ?? props.notifications
  createEffect(() => { if (props.notifications.length === 0 && !clearing()) setExpanded(false) })
  let clearTimer: number | undefined
  onCleanup(() => window.clearTimeout(clearTimer))
  const preferred = createMemo(() => {
    const staying = items().filter((item) => item.persistent)
    const slots = Math.max(0, 3 - staying.length)
    const timed = slots === 0 ? [] : items().filter((item) => !item.persistent).slice(-slots)
    return new Set([...staying.slice(-3), ...timed].map((item) => item.id))
  })
  const folded = () => items().length - preferred().size
  const shown = (item: ProductToastItem) => expanded() || preferred().has(item.id)
  const clear = () => {
    if (clearing()) return
    // Keep the current rows and their geometry until the fade completes; folded rows never enter layout.
    const ids = props.notifications.map((item) => item.id)
    const dismissAdjusted = props.onDismissAdjusted
    setClearSnapshot([...props.notifications])
    setClearing(true)
    clearTimer = window.setTimeout(() => {
      for (const id of ids) props.onDismiss(id)
      dismissAdjusted?.()
      setExpanded(false)
      setClearing(false)
      setClearSnapshot(undefined)
    }, 200)
  }
  let toastList!: HTMLDivElement
  return <div class="dinkster-toast-stack" aria-live="polite" data-placement={props.placement ?? 'page'} data-clearing={clearing() ? '' : undefined}>
    <Show when={folded() > 0}>
      <div class="dinkster-toast-fold" data-hidden={clearing() ? '' : undefined}>
        <ProductButton density="panel" icon={expanded() ? ChevronUp : ChevronDown}
          aria-expanded={expanded()} onClick={() => setExpanded(!expanded())}>{expanded() ? strings.showFewerNotifications : formatProductString(strings.moreNotifications, { count: folded() })}</ProductButton>
        <ProductButton density="panel" icon={ListX} onClick={clear}>{strings.clearNotifications}</ProductButton>
      </div>
    </Show>
    <div ref={toastList} class="dinkster-toast-list" data-expanded={expanded() ? '' : undefined}>
      <For each={items().map((item) => item.id)}>{(id) => {
        const item = createMemo(() => items().find((notification) => notification.id === id)!)
        return <div class="dinkster-toast-row" data-folded={!shown(item()) ? '' : undefined} aria-hidden={!shown(item()) ? 'true' : undefined} inert={!shown(item())}>
          <ToastMessage notification={item()} onDismiss={() => props.onDismiss(id)} suspended={clearing()} />
        </div>
      }}</For>
    </div>
    <ProductScrollbar target={() => toastList} />
    {props.adjusted}
  </div>
}

function ToastMessage(props: { notification: ProductToastNotification; onDismiss: () => void; suspended?: boolean }) {
  const strings = useProductStrings()
  let toast!: HTMLDivElement
  createMessageLayout(() => toast)
  let timer: number | undefined
  let hovered = false
  let focused = false
  const [paused, setPaused] = createSignal(false)
  let remaining = rules.messages.success.timeoutMs
  let started: number | undefined
  const [leaving, setLeaving] = createSignal(false)
  let exitTimer: number | undefined
  const dismiss = () => {
    if (leaving() || props.suspended) return
    window.clearTimeout(timer)
    setLeaving(true)
    exitTimer = window.setTimeout(() => { if (!props.suspended) props.onDismiss() }, 200)
  }
  const schedule = () => {
    window.clearTimeout(timer)
    if (started !== undefined) remaining -= Date.now() - started
    started = undefined
    setPaused(hovered || focused)
    if (props.notification.persistent || leaving()) return
    if (hovered || focused) return
    started = Date.now()
    timer = window.setTimeout(dismiss, remaining)
  }
  createEffect(() => {
    props.notification
    untrack(() => {
      // Refreshing a notification must not undo its pending dismissal.
      if (leaving()) return
      window.clearTimeout(timer)
      window.clearTimeout(exitTimer)
      remaining = rules.messages.success.timeoutMs
      started = undefined
      setLeaving(false)
      schedule()
    })
  })
  onCleanup(() => { window.clearTimeout(timer); window.clearTimeout(exitTimer) })
  return (
    <div
      ref={toast}
      class="dinkster-toast-message"
      data-kind={props.notification.tone ?? 'success'}
      data-leaving={leaving() ? '' : undefined}
      data-paused={paused() ? '' : undefined}
      role={props.notification.tone === 'error' ? 'alert' : undefined}
      onPointerEnter={() => {
        hovered = true
        schedule()
      }}
      onPointerLeave={() => {
        hovered = false
        schedule()
      }}
      onFocusIn={() => {
        focused = true
        schedule()
      }}
      onFocusOut={(event) => {
        focused = toast.contains(event.relatedTarget as Node | null)
        schedule()
      }}
    >
      <ProductIcon icon={props.notification.tone === 'error' ? CircleAlert : props.notification.tone === 'info' ? Info : Check} />
      <span class="dinkster-message-copy" data-message-copy data-detail-below={props.notification.detailBelow ? '' : undefined}><span data-message-heading={props.notification.detail ? '' : undefined}>{props.notification.message}</span>
        <Show when={props.notification.detail}>{(detail) => <span class="dinkster-toast-detail">{detail()}</span>}</Show>
        <Show when={props.notification.subject}>{(subject) => <span class="dinkster-toast-subject">
          <ProductIcon icon={subject().icon} />{subject().name}
        </span>}</Show>
      </span>
      <span class="dinkster-message-actions" data-message-actions>
        <Show when={props.notification.action}>{(action) => <ProductButton density="panel" icon={action().pending ? undefined : action().icon} pending={action().pending === true} onClick={() => { action().onSelect(); if (!action().retain) dismiss() }}>{action().label}</ProductButton>}</Show>
        <ProductIconButton icon={X} label={strings.dismissNotification} onClick={dismiss} />
      </span>
      <Show when={!props.notification.persistent}><span class="dinkster-toast-lifetime" aria-hidden="true" /></Show>
    </div>
  )
}

export interface ProductConfirmationProps {
  title?: string
  consequence: JSX.Element
  actionLabel: string
  actionIcon?: LucideIcon | undefined
  actionFill?: ProductFill
  intent: ProductRole
  items?: readonly { readonly name: string; readonly detail?: string; readonly outcome: string }[] | undefined
  children?: JSX.Element
  error?: string | undefined
  pending?: boolean
  pendingMessage?: string | undefined
  disabled?: boolean
  onConfirm: () => void
  onCancel: () => void
}

function ConfirmationBody(props: ProductConfirmationProps & { inPlace?: boolean; popup?: boolean }) {
  const strings = useProductStrings()
  let cancel!: HTMLButtonElement
  onMount(() => queueMicrotask(() => {
    if (props.intent === 'remove' && !props.pending && cancel?.isConnected) cancel.focus({ preventScroll: true })
  }))
  return (
    <>
      <div class="dinkster-confirmation-copy" data-message-copy>
      <Show when={props.inPlace && props.title}><h2 class="dinkster-heading" data-message-heading>{props.title}</h2></Show>
      <Show when={props.consequence}><p class="dinkster-description">{props.consequence}</p></Show>
      <Show when={props.items?.length}>
        <ul class="dinkster-confirmation-items">
          <For each={props.items}>{(item) => <li>
            <span>{item.name}</span>
            <Show when={item.detail}><span class="dinkster-metadata">{item.detail}</span></Show>
            <span class="dinkster-confirmation-outcome">{item.outcome}</span>
          </li>}</For>
        </ul>
      </Show>
      {props.children}
      <Show when={props.error}><ProductNotice tone="error">{props.error}</ProductNotice></Show>
      </div>
      <div class="dinkster-confirmation-actions" data-progress-message={props.pendingMessage ? '' : undefined}
        data-message-actions={props.inPlace && !props.popup && !props.items?.length && !props.children && !(props.pending && props.pendingMessage) ? '' : undefined}>
        <Show when={props.pending && props.pendingMessage} fallback={<>
        <ProductButton icon={X} ref={cancel} autofocus={props.intent === 'remove'} disabled={props.pending} onClick={props.onCancel}>
          {strings.cancel}
        </ProductButton>
        <ProductButton
          icon={props.actionIcon}
          fill={props.actionFill ?? 'solid'}
          intent={props.intent}
          disabled={props.disabled === true}
          pending={props.pending === true}
          onClick={props.onConfirm}
        >
          {props.actionLabel}
        </ProductButton>
        </>}>
          <span class="dinkster-description" role="status">{props.pendingMessage}</span>
        </Show>
      </div>
    </>
  )
}

export function ProductConfirmation(props: ProductConfirmationProps & { surface?: 'filled' | 'inherit' | 'popup' }) {
  let element!: HTMLElement
  createMessageLayout(() => element)
  return (
    <section ref={element} class="dinkster-confirmation" data-surface={props.surface ?? 'filled'} onClick={(event) => event.stopPropagation()} onKeyDown={(event) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        event.stopPropagation()
        if (!props.pending) props.onCancel()
      }
    }}>
      <ConfirmationBody {...props} inPlace popup={props.surface === 'popup'} />
    </section>
  )
}

export function ProductConfirmationDialog(props: ProductConfirmationProps & {
  title: string
  testId?: string | undefined
  modalId?: string | undefined
}) {
  return <ProductDialog title={props.title} pending={props.pending === true} onDismiss={props.onCancel}
    size="confirmation" testId={props.testId} modalId={props.modalId}>
    <ConfirmationBody {...props} />
  </ProductDialog>
}

export function ProductDialog(props: {
  title: string
  children: JSX.Element
  /** The footer action; the dialog owns its preceding Cancel and alignment. */
  action?: JSX.Element
  secondaryAction?: JSX.Element
  dismissLabel?: string | undefined
  onDismiss: () => void
  pending?: boolean
  /** Keep dismissal controls drawn while a caller's capture guard holds them. */
  holdDismissal?: boolean
  size?: 'default' | 'wide' | 'confirmation'
  /** Content that arrives after the dialog opens extends it downward; its top edge stays put. */
  growth?: 'down'
  testId?: string | undefined
  modalId?: string | undefined
}) {
  const strings = useProductStrings()
  let dialog!: HTMLDialogElement
  const id = createUniqueId()
  let retired = false
  onMount(() => dialog.showModal())
  onCleanup(() => {
    retired = true
    if (dialog.open) dialog.close()
  })
  return (
    <dialog
      ref={dialog}
      class="dinkster-dialog"
      data-size={props.size ?? 'default'}
      data-growth={props.growth}
      data-testid={props.testId}
      data-modal={props.modalId}
      aria-labelledby={id}
      onPointerDown={(event) => {
        if (props.size !== 'confirmation') return
        const rect = dialog.getBoundingClientRect()
        if (event.target === dialog && (event.clientX < rect.left || event.clientX > rect.right ||
          event.clientY < rect.top || event.clientY > rect.bottom)) {
          event.preventDefault()
          if (!props.pending) dialog.close()
        }
      }}
      onKeyDown={(event) => {
        // Browsers stop honoring a cancelled `cancel` event after repeated
        // presses, so Escape itself is cancelled while an operation is pending.
        if (event.key === 'Escape' && props.pending) event.preventDefault()
        if (event.key !== 'Tab') return
        const focusable = [
          ...dialog.querySelectorAll<HTMLElement>(
            'button:not(:disabled), [href], input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex="-1"])',
          ),
        ].filter((element) => element.getClientRects().length > 0)
        const first = focusable[0]
        const last = focusable[focusable.length - 1]
        if (!first) {
          event.preventDefault()
          dialog.focus()
          return
        }
        if (event.shiftKey && document.activeElement === first) {
          event.preventDefault()
          last?.focus()
        } else if (!event.shiftKey && document.activeElement === last) {
          event.preventDefault()
          first?.focus()
        }
      }}
      onCancel={(event) => {
        if (props.pending) event.preventDefault()
      }}
      onClose={() => {
        if (retired) return
        if (props.pending) dialog.showModal()
        else props.onDismiss()
      }}
    >
      <div class="dinkster-stack">
        <header class="dinkster-dialog-header">
          <h2 id={id} class="dinkster-heading">
            {props.title}
          </h2>
          <Show when={!props.pending || props.holdDismissal}>
            <ProductIconButton
              icon={X}
              label={strings.close}
              tabIndex={props.pending ? -1 : undefined}
              onClick={() => { if (!props.pending) dialog.close() }}
            />
          </Show>
        </header>
        {props.children}
        <Show when={props.action}>{(action) => (
          <footer class="dinkster-dialog-actions">
            <Show when={props.secondaryAction}>{(secondary) => <div class="dinkster-dialog-secondary-action">{secondary()}</div>}</Show>
            <div class="dinkster-dialog-primary-actions">
              <ProductButton icon={X} tabIndex={props.pending && props.holdDismissal ? -1 : undefined} disabled={props.pending === true && !props.holdDismissal} onClick={() => { if (!props.pending) props.onDismiss() }}>{props.dismissLabel ?? strings.cancel}</ProductButton>
              {action()}
            </div>
          </footer>
        )}</Show>
      </div>
    </dialog>
  )
}
