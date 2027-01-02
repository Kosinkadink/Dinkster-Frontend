import {
  For,
  Show,
  createComputed,
  createContext,
  createSignal,
  createUniqueId,
  onCleanup,
  onMount,
  splitProps,
  useContext,
  type JSX,
} from 'solid-js'
import { Icon as LucideBaseIcon, type IconNode, type LucideIcon } from 'lucide-solid'
import { buttonIconNodes } from '@dinkster/canvas'
import CircleAlert from 'lucide-solid/icons/circle-alert'
import Clock from 'lucide-solid/icons/clock'
import LoaderCircle from 'lucide-solid/icons/loader-circle'
import RotateCcw from 'lucide-solid/icons/rotate-ccw'
import Search from 'lucide-solid/icons/search'
import X from 'lucide-solid/icons/x'
import { Dynamic } from 'solid-js/web'
import rules from '@dinkster/branding/rules' with { type: 'json' }
import { useProductStrings } from './strings.js'
import { useFieldFocus } from './field-focus.js'
import { ProductShortcut, productShortcutKeys } from './shortcut.js'
import { ProductSelect } from './select.js'
import { ProductScrollbar } from './scroll.js'
import githubMark from '../../../branding/providers/github-mark.svg?url'
import googleMark from '../../../branding/providers/google-mark.svg?url'

/** Reserve the widest translated state label without adding it to the accessible name. */
export function ProductActionLabel(props: {
  readonly labels?: readonly string[] | undefined
  readonly icon?: LucideIcon | undefined
  readonly pending?: boolean | undefined
  readonly children: JSX.Element
}) {
  const content = () => <><Show when={props.pending} fallback={
    <Show when={props.icon}>{(icon) => <ProductIcon icon={icon()} />}</Show>
  }><span class="dinkster-spinner" aria-hidden="true" /></Show>{props.children}</>
  return (
    <Show when={props.labels?.length} fallback={content()}>
      <span class="dinkster-action-label" data-icon={props.icon || props.pending ? '' : undefined}>
        <For each={props.labels}>{(label) => <span class="dinkster-action-label-reserve" data-label={label} aria-hidden="true" />}</For>
        <span>{content()}</span>
      </span>
    </Show>
  )
}

export type ProductRole = keyof typeof rules.buttonRoles
export type ProductFill = keyof typeof rules.buttonFills

type ButtonAttributes = Omit<
  JSX.ButtonHTMLAttributes<HTMLButtonElement>,
  'style' | 'class' | 'role'
>

/** Follows `icon`, so a control can swap its icon with its state, as Record becomes Stop. */
export function ProductIcon(props: { icon: LucideIcon }) {
  return <Dynamic component={props.icon} class="dinkster-icon" aria-hidden="true" />
}

/** Keep a conditional control's actual dimensions without exposing an unavailable action. */
export function ProductReservedControl(props: {
  readonly visible: boolean
  readonly layout?: 'block'
  readonly fallback?: JSX.Element
  readonly children: JSX.Element
}) {
  return <span class="dinkster-reserved-control" data-layout={props.layout}>
    <span class="dinkster-reserved-control-content" data-visible={props.visible}
      aria-hidden={!props.visible || undefined} inert={!props.visible}>{props.children}</span>
    <Show when={!props.visible}><span class="dinkster-reserved-control-fallback">{props.fallback}</span></Show>
  </span>
}

/** Resolve the same named icons used by declared canvas buttons. */
export function declaredButtonIcon(name: string | undefined): LucideIcon | undefined {
  const nodes = buttonIconNodes(name)
  return nodes ? (props) => <LucideBaseIcon {...props} iconNode={nodes as IconNode} /> : undefined
}

export function ProductRunActivity(props: {
  readonly running: number
  readonly waiting: number
  readonly label: string
}) {
  return (
    <span class="dinkster-run-activity" role="img" aria-label={props.label}>
      <Show when={props.running > 0}>
        <span class="dinkster-run-activity-running" aria-hidden="true">
          <ProductIcon icon={LoaderCircle} />
          <span>{props.running}</span>
        </span>
      </Show>
      <Show when={props.waiting > 0}>
        <span class="dinkster-run-activity-waiting" aria-hidden="true">
          <ProductIcon icon={Clock} /><span>{props.waiting}</span>
        </span>
      </Show>
    </span>
  )
}

export function ProductRunIcon(props: {
  readonly icon: LucideIcon
  readonly running?: boolean | undefined
  readonly queued?: boolean | undefined
  readonly result?: 'finished' | 'failed' | undefined
}) {
  return (
    <span
      class="dinkster-run-icon"
      data-running={props.running ? '' : undefined}
      data-queued={props.queued ? '' : undefined}
      data-result={props.running || props.queued ? undefined : props.result}
      aria-hidden="true"
    >
      <ProductIcon icon={props.icon} />
    </span>
  )
}

function Button(
  props: ButtonAttributes & {
    intent: ProductRole | undefined
    fill: ProductFill | 'quiet'
    pending?: boolean | undefined
    icon?: LucideIcon | undefined
    labels?: readonly string[] | undefined
    iconOnly?: boolean
    menuTrigger?: boolean
  },
) {
  useFieldFocus()
  const [local, button] = splitProps(props, [
    'intent',
    'fill',
    'pending',
    'icon',
    'labels',
    'iconOnly',
    'menuTrigger',
    'disabled',
    'onClick',
    'ref',
    'children',
  ])
  let element: HTMLButtonElement | undefined
  // The disabled attribute drops keyboard focus to the page. A button that is
  // pending, or that becomes unavailable while it holds focus (Save after a
  // successful save), stays focusable and is announced as unavailable until
  // focus leaves it.
  const [heldFocus, setHeldFocus] = createSignal(false)
  createComputed(() => {
    if (local.disabled && element && document.activeElement === element)
      setHeldFocus(true)
  })
  const focusable = () => local.pending === true || heldFocus()
  const unavailable = () => local.pending === true || local.disabled === true
  return (
    <button
      {...button}
      ref={(node) => {
        element = node
        node.addEventListener('blur', () => setHeldFocus(false))
        ;(local.ref as ((node: HTMLButtonElement) => void) | undefined)?.(node)
      }}
      type={button.type ?? 'button'}
      class={local.menuTrigger ? 'dinkster-button dinkster-menu-trigger' : 'dinkster-button'}
      data-role={local.intent ?? 'neutral'}
      data-fill={local.fill}
      data-icon-only={local.iconOnly ? '' : undefined}
      disabled={local.disabled === true && !focusable()}
      aria-disabled={unavailable() && focusable() ? 'true' : undefined}
      aria-busy={local.pending ? 'true' : undefined}
      onClick={(event) => {
        if (unavailable()) {
          event.preventDefault()
          return
        }
        const handler = local.onClick
        if (typeof handler === 'function') handler(event)
        else if (handler) handler[0](handler[1], event)
      }}
    >
      <ProductActionLabel labels={local.labels} icon={local.icon} pending={local.pending}>
        {local.children}
      </ProductActionLabel>
    </button>
  )
}

export function ProductButton(
  props: ButtonAttributes & {
    intent?: ProductRole
    fill?: ProductFill
    icon?: LucideIcon | undefined
    labels?: readonly string[] | undefined
    pending?: boolean
    /** panel: as tall as a list row, for the dense settings of a side panel. */
    density?: 'panel'
  },
) {
  const [local, button] = splitProps(props, [
    'intent',
    'fill',
    'pending',
    'density',
    'icon',
    'labels',
    'children',
  ])
  return (
    <Button
      {...button}
      data-density={local.density}
      intent={local.intent}
      fill={local.fill ?? 'outline'}
      pending={local.pending}
      icon={local.icon}
      labels={local.labels}
    >
      {local.children}
    </Button>
  )
}

/** A failed operation keeps its action and words while the next attempt runs. */
export function ProductRetryButton(props: {
  onClick: () => unknown
  pending?: boolean | undefined
  disabled?: boolean | undefined
  iconOnly?: boolean | undefined
  'data-testid'?: string | undefined
  'data-action'?: string | undefined
  'data-focused'?: boolean | undefined
  tabindex?: string | undefined
  onPointerDown?: JSX.EventHandlerUnion<HTMLButtonElement, PointerEvent> | undefined
  onKeyDown?: JSX.EventHandlerUnion<HTMLButtonElement, KeyboardEvent> | undefined
  ref?: JSX.ButtonHTMLAttributes<HTMLButtonElement>['ref'] | undefined
}) {
  const strings = useProductStrings()
  const [running, setRunning] = createSignal(false)
  const pending = () => running() || props.pending === true
  const retry = async () => {
    if (pending() || props.disabled) return
    setRunning(true)
    try { await props.onClick() }
    finally { setRunning(false) }
  }
  return <Show when={props.iconOnly} fallback={
    <ProductButton density="panel" icon={pending() ? undefined : RotateCcw}
      pending={pending()} disabled={props.disabled} onClick={retry}
      ref={props.ref} onKeyDown={props.onKeyDown}
      aria-label={strings.tryAgain}
      data-retry="" data-testid={props['data-testid']}>{strings.tryAgain}</ProductButton>
  }>
    <ProductIconButton icon={RotateCcw} fill="outline" label={strings.tryAgain}
      pending={pending()} disabled={props.disabled} onClick={retry}
      ref={props.ref} onKeyDown={props.onKeyDown}
      data-action={props['data-action']} data-focused={props['data-focused']}
      tabindex={props.tabindex} onPointerDown={props.onPointerDown}
      data-retry="" data-testid={props['data-testid']} />
  </Show>
}

export function ProductWindowAction(
  props: Omit<ButtonAttributes, 'children' | 'aria-label' | 'title'> & {
    label: string
    labelContent?: JSX.Element
    icon: LucideIcon
    showIcon?: boolean
    shortcut?: string
    intent?: ProductRole
    pending?: boolean
  },
) {
  const [local, button] = splitProps(props, [
    'label',
    'labelContent',
    'icon',
    'showIcon',
    'shortcut',
    'intent',
    'pending',
  ])
  return (
    <span class="dinkster-window-action" data-show-icon={local.showIcon ? '' : undefined}>
      <ProductButton
        {...button}
        intent={local.intent ?? 'neutral'}
        pending={local.pending ?? false}
        aria-label={local.label}
        data-tooltip-label={local.label}
        data-tooltip-shortcut={local.shortcut}
        aria-description={local.shortcut ? productShortcutKeys(local.shortcut).join('+') : undefined}
      >
        <span class="dinkster-window-action-icon" aria-hidden="true">
          <ProductIcon icon={local.icon} />
        </span>
        <span class="dinkster-window-action-label" data-tooltip-visible-label="">
          {local.labelContent ?? local.label}
        </span>
        <Show when={local.shortcut}>
          {(shortcut) => (
            <ProductShortcut keys={shortcut()} />
          )}
        </Show>
      </ProductButton>
    </span>
  )
}

export function ProductProviderButton(
  props: ButtonAttributes & {
    provider: 'github' | 'google'
    pending?: boolean
  },
) {
  const [local, button] = splitProps(props, ['provider', 'children'])
  return (
    <div class="dinkster-provider">
      <ProductButton {...button}>
        <img
          class="dinkster-provider-logo"
          src={local.provider === 'github' ? githubMark : googleMark}
          alt=""
        />
        {local.children}
      </ProductButton>
    </div>
  )
}

export function ProductIconButton(
  props: Omit<ButtonAttributes, 'children' | 'aria-label' | 'title'> & {
    label: string
    labelContent?: JSX.Element
    /** Non-interactive attention drawn over the icon's corner. */
    badge?: JSX.Element
    icon: LucideIcon
    intent?: ProductRole | undefined
    /** outline: the dim filled body of its role, for a row of media transport controls. */
    fill?: 'quiet' | 'outline'
    pending?: boolean
    'data-tooltip-label'?: string | undefined
  },
) {
  const [local, button] = splitProps(props, [
    'label',
    'labelContent',
    'badge',
    'icon',
    'intent',
    'fill',
    'pending',
  ])
  return (
    <Button
      {...button}
      intent={local.intent}
      fill={local.fill ?? 'quiet'}
      pending={local.pending}
      icon={local.icon}
      iconOnly={local.labelContent === undefined}
      menuTrigger={button['aria-haspopup'] === 'menu'}
      aria-label={local.label}
      data-tooltip-label={'data-tooltip-label' in button ? button['data-tooltip-label'] : (local.labelContent === undefined ? local.label : undefined)}
    >
      {local.labelContent}
      <Show when={local.badge}><span class="dinkster-icon-button-badge">{local.badge}</span></Show>
    </Button>
  )
}

/**
 * The slim X that cancels a run: muted at rest, coral under the pointer. Its
 * label names the job it cancels, or says that it opens the list instead.
 */
export function ProductCancelButton(
  props: Omit<ButtonAttributes, 'children' | 'aria-label' | 'title'> & {
    label: string
    pending?: boolean
  },
) {
  const [local, button] = splitProps(props, ['label', 'pending'])
  return (
    <Button
      {...button}
      intent={undefined}
      fill="quiet"
      iconOnly
      pending={local.pending}
      data-cancel=""
      aria-label={local.label}
      data-tooltip-label={local.label}
    >
      <Show when={!local.pending}>
        <ProductIcon icon={X} />
      </Show>
    </Button>
  )
}

/** One choice of a few, shown side by side. */
export function ProductSegmented(props: {
  label: string
  value: string
  /** Use the shared dropdown when the one-row choices exceed available width. */
  overflow?: 'select'
  /**
   * `disabled` is the reason an option cannot be chosen. The option keeps its
   * place, and the reason is its accessible description and its tooltip.
   */
  options: readonly { value: string; label: string; icon?: LucideIcon; disabled?: string | undefined }[]
  onChange: (value: string) => void
  /** Draws only each option's icon; its label stays its name and its tooltip. */
  iconOnly?: boolean | undefined
}) {
  useFieldFocus()
  const name = createUniqueId()
  const [collapsed, setCollapsed] = createSignal(false)
  let container: HTMLDivElement | undefined
  let row: HTMLDivElement | undefined
  onMount(() => {
    if (!container || !row) return
    const measure = () => setCollapsed(row!.getBoundingClientRect().width > container!.clientWidth)
    const observer = new ResizeObserver(measure)
    observer.observe(container)
    observer.observe(row)
    measure()
    onCleanup(() => observer.disconnect())
  })
  const segments = () => (
    <div ref={row} class="dinkster-segmented" data-icon-only={props.iconOnly === true ? '' : undefined} role="radiogroup" aria-label={props.label}
      aria-hidden={collapsed() || undefined} inert={collapsed()}>
      <For each={props.options}>
        {(option) => {
          const reasonId = createUniqueId()
          return (
            <>
              <label class="dinkster-segment" data-tooltip-label={option.disabled ?? (props.iconOnly === true ? option.label : undefined)}>
                <input
                  type="radio"
                  class="dinkster-visually-hidden"
                  name={name}
                  value={option.value}
                  checked={props.value === option.value}
                  disabled={option.disabled !== undefined}
                  aria-describedby={option.disabled === undefined ? undefined : reasonId}
                  onChange={() => props.onChange(option.value)}
                />
                <Show when={option.icon}>{(icon) => <ProductIcon icon={icon()} />}</Show>
                <Show when={props.iconOnly === true} fallback={<span>{option.label}</span>}>
                  <span class="dinkster-visually-hidden">{option.label}</span>
                </Show>
              </label>
              {/* Outside the label, so the reason never joins the option's name. */}
              <Show when={option.disabled}>
                {(reason) => <span id={reasonId} class="dinkster-visually-hidden">{reason()}</span>}
              </Show>
            </>
          )
        }}
      </For>
    </div>
  )
  return (
    <Show when={props.overflow === 'select'} fallback={segments()}>
      <div ref={container} class="dinkster-segmented-fit" data-collapsed={collapsed() ? '' : undefined}>
        <div class="dinkster-segmented-measure">{segments()}</div>
        <Show when={collapsed()}>
          <ProductSelect aria-label={props.label} value={props.value} onChange={props.onChange}
            disabled={props.options.every((option) => option.disabled !== undefined)}
            options={props.options.map((option) => ({ ...option, disabled: option.disabled !== undefined }))} />
        </Show>
      </div>
    </Show>
  )
}

/**
 * A picture with a caption that opens what it shows, such as a workflow or
 * an output. Without a picture the tile keeps its size and shows `empty`.
 */
export function ProductTile(props: {
  label: string
  caption?: string
  detail?: string
  picture?: JSX.Element
  empty?: JSX.Element
  disabled?: boolean
  tooltip?: string | undefined
  onClick: () => void
}) {
  useFieldFocus()
  return (
    <button
      type="button"
      class="dinkster-tile"
      aria-label={props.caption ? undefined : props.label}
      disabled={props.disabled}
      data-tooltip-label={props.tooltip}
      onClick={() => props.onClick()}
    >
      <span class="dinkster-tile-picture">
        <Show
          when={props.picture}
          fallback={<span class="dinkster-tile-empty">{props.empty}</span>}
        >
          {(picture) => picture()}
        </Show>
      </span>
      <Show when={props.caption}>
        <span class="dinkster-tile-caption">
          <span class="dinkster-tile-name">{props.caption}</span>
          <Show when={props.detail}>
            <span class="dinkster-tile-detail">{props.detail}</span>
          </Show>
        </span>
      </Show>
    </button>
  )
}

export function ProductLink(
  props: Omit<JSX.AnchorHTMLAttributes<HTMLAnchorElement>, 'style' | 'class'>,
) {
  useFieldFocus()
  return <a {...props} class="dinkster-link" />
}

export function ProductSpinner(props: { label?: string }) {
  const strings = useProductStrings()
  return (
    <span class="dinkster-spinner-status" role="status">
      <span class="dinkster-spinner" aria-hidden="true" />
      <span class="dinkster-visually-hidden">
        {props.label ?? strings.loading}
      </span>
    </span>
  )
}

export function ProductTextInput(
  props: Omit<
    JSX.InputHTMLAttributes<HTMLInputElement>,
    'class' | 'style' | 'type'
  > & {
    type?: 'text' | 'email' | 'password' | 'url' | 'search' | 'tel'
    /** canvas: inside a node row. panel: as tall as a list row, in body type, for the dense settings of a side panel. */
    density?: 'canvas' | 'panel'
  },
) {
  useFieldFocus()
  const [local, input] = splitProps(props, ['density'])
  return (
    <input {...input} spellcheck={false} data-density={local.density} class="dinkster-input" />
  )
}

export function ProductSearchInput(
  props: Omit<Parameters<typeof ProductTextInput>[0], 'type'> & {
    clearLabel: string
  },
) {
  const [local, input] = splitProps(props, ['clearLabel'])
  return (
    <span class="dinkster-search-entry">
      <ProductIcon icon={Search} />
      <ProductTextInput {...input} type="search" placeholder={input.placeholder || ' '} />
      <ProductIconButton
        label={local.clearLabel}
        icon={X}
        onPointerDown={(event) => { if (event.button === 0) event.preventDefault() }}
        onClick={(event) => {
          const field = event.currentTarget.parentElement!.querySelector('input')!
          if (field.matches(':disabled') || field.readOnly) return
          field.focus()
          field.value = ''
          field.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'deleteContentBackward' }))
          field.dispatchEvent(new Event('search', { bubbles: true }))
        }}
      />
    </span>
  )
}

const ProductSpellcheckContext = createContext<() => boolean>(() => true)

export function ProductSpellcheckProvider(props: { readonly enabled: boolean; readonly children: JSX.Element }) {
  return <ProductSpellcheckContext.Provider value={() => props.enabled}>{props.children}</ProductSpellcheckContext.Provider>
}

export function useProductSpellcheck(): () => boolean {
  return useContext(ProductSpellcheckContext)
}

export function ProductTextArea(
  props: Omit<
    JSX.TextareaHTMLAttributes<HTMLTextAreaElement>,
    'class' | 'style'
  > & { density?: 'canvas' },
) {
  useFieldFocus()
  const spellcheck = useProductSpellcheck()
  const [local, input] = splitProps(props, ['density', 'ref'])
  let area!: HTMLTextAreaElement
  return <>
    <textarea {...input} ref={(element) => {
      area = element
      ;(local.ref as ((element: HTMLTextAreaElement) => void) | undefined)?.(element)
    }} spellcheck={spellcheck() && (input.spellcheck ?? true)} data-density={local.density} class="dinkster-input dinkster-textarea" />
    {/* A canvas row's one-line field never shows a bar. */}
    <Show when={local.density !== 'canvas'}><ProductScrollbar target={() => area} /></Show>
  </>
}

export function ProductCheckbox(
  props: Omit<
    JSX.InputHTMLAttributes<HTMLInputElement>,
    'class' | 'style' | 'type'
  > & { label: string },
) {
  useFieldFocus()
  const [local, input] = splitProps(props, ['label', 'children'])
  return (
    <label class="dinkster-choice">
      <input
        {...input}
        type="checkbox"
        class="dinkster-check dinkster-visually-hidden"
      />
      <span class="product-checkbox-mark" aria-hidden="true" />
      <span>{local.label}</span>
    </label>
  )
}

/** An on/off setting that changes the moment it is pressed. */
export function ProductSwitch(props: {
  id?: string
  testId?: string
  checked: boolean
  label: string
  'aria-describedby'?: string | undefined
  disabled?: boolean
  onChange: (next: boolean) => void
}) {
  useFieldFocus()
  return (
    <button
      id={props.id}
      type="button"
      role="switch"
      class="dinkster-switch"
      data-testid={props.testId}
      aria-checked={props.checked}
      aria-label={props.label}
      aria-describedby={props['aria-describedby']}
      disabled={props.disabled}
      onPointerDown={(event) => event.stopPropagation()}
      onClick={(event) => {
        event.stopPropagation()
        props.onChange(!props.checked)
      }}
    >
      <span class="dinkster-switch-knob" aria-hidden="true" />
    </button>
  )
}

export function ProductRadio(
  props: Omit<
    JSX.InputHTMLAttributes<HTMLInputElement>,
    'class' | 'style' | 'type'
  > & { label: string },
) {
  useFieldFocus()
  const [local, input] = splitProps(props, ['label', 'children'])
  return (
    <label class="dinkster-choice">
      <input {...input} type="radio" class="dinkster-check dinkster-visually-hidden" />
      <span class="product-radio-mark" aria-hidden="true" />
      <span>{local.label}</span>
    </label>
  )
}

export function ProductFieldError(props: { id?: string | undefined; testId?: string; children: JSX.Element }) {
  return <p id={props.id} data-testid={props.testId} class="dinkster-field-error" role="alert">
    <ProductIcon icon={CircleAlert} />{props.children}
  </p>
}

export function ProductField(props: (
  | { label: string; layout?: 'inline' | 'responsive' }
  | { label?: never; layout: 'self-labeled' }
) & {
  description?: JSX.Element
  error?: string
  controls?: JSX.Element
  children: (attributes: {
    id: string
    'aria-describedby': string | undefined
    'aria-invalid': 'true' | undefined
  }) => JSX.Element
}) {
  const id = createUniqueId()
  return (
    <div class="dinkster-field" data-layout={props.layout}>
      <Show when={props.label}>
        <label for={id}>{props.label}</label>
      </Show>
      {props.children({
        id,
        get 'aria-describedby'() {
          return props.error || props.description ? `${id}-message` : undefined
        },
        get 'aria-invalid'() {
          return props.error ? 'true' : undefined
        },
      })}
      <Show when={props.error} fallback={<Show when={props.description}>
        <p id={`${id}-message`} class="dinkster-description">{props.description}</p>
      </Show>}>
        <ProductFieldError id={`${id}-message`}>{props.error}</ProductFieldError>
      </Show>
      <Show when={props.controls}>
        <div class="dinkster-field-controls">{props.controls}</div>
      </Show>
    </div>
  )
}
