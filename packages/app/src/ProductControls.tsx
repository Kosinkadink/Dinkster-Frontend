import { splitProps, type JSX } from 'solid-js'
import { ProductActionLabel, ProductResizeHandle, useProductSpellcheck, ProductScrollbar } from '@dinkster/ui'
import { ChevronDown, type LucideIcon } from 'lucide-solid'
import { useAppMessage } from './locale.js'

export type ProductButtonVariant = 'primary' | 'secondary' | 'accent' | 'danger' | 'ghost'
export type ProductControlSize = 'control' | 'compact'

export function ProductChoiceField(props: Omit<JSX.ButtonHTMLAttributes<HTMLButtonElement>, 'style'>) {
  const [local, button] = splitProps(props, ['class', 'children'])
  return <button {...button} type="button"
    class={`dinkster-input dinkster-select-trigger${local.class ? ` ${local.class}` : ''}`}>
    <span class="dinkster-canvas-list-label">{local.children}</span>
    <ChevronDown class="dinkster-icon" aria-hidden="true" />
  </button>
}

export function ProductButton(props: JSX.ButtonHTMLAttributes<HTMLButtonElement> & {
  readonly variant?: ProductButtonVariant
  readonly size?: ProductControlSize
  /** Tabs and dock chrome own their tokenized shape and interaction states. */
  readonly surface?: 'host'
  readonly loading?: boolean
  readonly icon?: LucideIcon | undefined
  readonly labels?: readonly string[] | undefined
}) {
  const [local, button] = splitProps(props, ['variant', 'size', 'surface', 'loading', 'icon', 'class', 'children', 'disabled', 'labels'])
  return (
    <button
      {...button}
      class={`${local.surface === 'host' ? 'product-host-button' : 'product-button'}${local.class ? ` ${local.class}` : ''}`}
      data-variant={local.variant ?? 'secondary'}
      data-size={local.size ?? 'control'}
      aria-busy={local.loading === true ? 'true' : button['aria-busy']}
      disabled={local.disabled === true || local.loading === true}
    ><ProductActionLabel icon={local.icon} labels={local.labels}>{local.children}</ProductActionLabel></button>
  )
}

type ProductTextInputType = 'text' | 'search' | 'url' | 'password' | 'email' | 'tel'

export function ProductFileInput(props: Omit<JSX.InputHTMLAttributes<HTMLInputElement>, 'type' | 'hidden'>) {
  return <input {...props} type="file" hidden />
}

export function ProductTextInput(props: Omit<JSX.InputHTMLAttributes<HTMLInputElement>, 'type'> & {
  readonly type?: ProductTextInputType
  readonly invalid?: boolean
}) {
  const [local, input] = splitProps(props, ['class', 'invalid'])
  return (
    <input
      {...input}
      spellcheck={false}
      class={`product-text-input${local.class ? ` ${local.class}` : ''}`}
      aria-invalid={local.invalid === true ? 'true' : input['aria-invalid']}
    />
  )
}

export function ProductTextArea(props: JSX.TextareaHTMLAttributes<HTMLTextAreaElement> & {
  readonly invalid?: boolean
  /** Canvas and code hosts already own their scrollbar and resize geometry. */
  readonly surface?: 'host'
}) {
  const [local, textarea] = splitProps(props, ['class', 'invalid', 'ref', 'surface'])
  const spellcheck = useProductSpellcheck()
  const message = useAppMessage()
  let control!: HTMLTextAreaElement
  const field = () => (
      <textarea
        {...textarea}
        ref={(element) => {
          control = element
          if (typeof local.ref === 'function') local.ref(element)
        }}
        spellcheck={spellcheck() && (textarea.spellcheck ?? true)}
        class={`product-text-area${local.class ? ` ${local.class}` : ''}`}
        aria-invalid={local.invalid === true ? 'true' : textarea['aria-invalid']}
      />
  )
  if (local.surface === 'host') return field()
  return (
    <div class="product-text-area-surface">
      {field()}
      <ProductScrollbar />
      <ProductResizeHandle target={() => control} label={message('common.resizeTextArea')} axis="vertical" disabled={textarea.disabled === true} />
    </div>
  )
}

export type ProductCheckboxState = boolean | 'mixed'

export function ProductCheckbox(props: {
  readonly checked: ProductCheckboxState
  readonly onChange: (checked: boolean) => void
  readonly id?: string
  readonly class?: string
  readonly testId?: string
  readonly ariaLabel?: string
  readonly ariaLabelledBy?: string
  readonly ariaDescribedBy?: string | undefined
  readonly ariaInvalid?: boolean
  readonly disabled?: boolean
  readonly enterActivates?: boolean
  readonly dataAttributes?: Readonly<Record<`data-${string}`, string | undefined>>
}) {
  const activate = (): void => {
    if (props.disabled !== true) props.onChange(props.checked !== true)
  }
  return (
    <button
      {...props.dataAttributes}
      id={props.id}
      type="button"
      class={`product-checkbox${props.class ? ` ${props.class}` : ''}`}
      data-testid={props.testId}
      role="checkbox"
      aria-checked={props.checked}
      aria-label={props.ariaLabel}
      aria-labelledby={props.ariaLabelledBy}
      aria-describedby={props.ariaDescribedBy}
      aria-invalid={props.ariaInvalid ? 'true' : undefined}
      disabled={props.disabled}
      onClick={activate}
      onKeyDown={(event) => {
        if (event.key !== 'Enter') return
        event.preventDefault()
        if (props.enterActivates === true) activate()
      }}
    >
      <span class="product-checkbox-mark" aria-hidden="true" />
    </button>
  )
}

export function ProductRadio(props: {
  readonly checked: boolean
  readonly onSelect: () => void
  readonly class?: string
  readonly ariaLabel?: string
  readonly ariaLabelledBy?: string
  readonly disabled?: boolean
  readonly children?: JSX.Element
}) {
  let control!: HTMLButtonElement
  const select = (): void => {
    if (props.disabled !== true && props.checked !== true) props.onSelect()
  }
  const move = (delta: -1 | 1): void => {
    const group = control.closest('[role="radiogroup"]')
    if (!group) return
    const radios = [...group.querySelectorAll<HTMLButtonElement>('[role="radio"]')]
    const current = radios.indexOf(control)
    for (let offset = 1; offset <= radios.length; offset += 1) {
      const next = radios[(current + delta * offset + radios.length) % radios.length]
      if (!next || next.disabled) continue
      next.focus()
      next.click()
      return
    }
  }
  return (
    <button
      ref={control}
      type="button"
      class={`product-radio${props.class ? ` ${props.class}` : ''}`}
      role="radio"
      aria-checked={props.checked}
      aria-label={props.ariaLabel}
      aria-labelledby={props.ariaLabelledBy}
      disabled={props.disabled}
      tabindex={props.checked ? 0 : -1}
      onClick={select}
      onKeyDown={(event) => {
        if (event.key === 'Enter') {
          event.preventDefault()
          return
        }
        const delta = event.key === 'ArrowRight' || event.key === 'ArrowDown'
          ? 1
          : event.key === 'ArrowLeft' || event.key === 'ArrowUp'
            ? -1
            : undefined
        if (delta === undefined) return
        event.preventDefault()
        move(delta)
      }}
    >
      <span class="product-radio-mark" aria-hidden="true" />
      {props.children}
    </button>
  )
}
