import { formatByteSize, parseByteSize } from '@dinkster/core'
import {
  Show,
  createEffect,
  createSignal,
  createUniqueId,
  on,
  splitProps,
  type ComponentProps,
} from 'solid-js'
import CircleAlert from 'lucide-solid/icons/circle-alert'
import { ProductIcon, ProductTextInput } from './controls.js'
import { useProductStrings } from './strings.js'

export function ProductByteSizeInput(
  props: Omit<
    ComponentProps<typeof ProductTextInput>,
    'value' | 'onInput' | 'onChange' | 'onBlur' | 'onKeyDown' | 'ref'
  > &
    (
      | {
          readonly allowExpressions?: false
          readonly value: number
          readonly onCommit: (bytes: number) => void
        }
      | {
          readonly allowExpressions: true
          readonly value: number | string | undefined
          readonly onCommit: (value: number | string | undefined) => void
        }
    ) & {
      readonly minimum?: number | undefined
      readonly error?: string | undefined
    },
) {
  const [local, input] = splitProps(props, [
    'value',
    'allowExpressions',
    'onCommit',
    'minimum',
    'error',
    'disabled',
    'aria-describedby',
    'aria-invalid',
  ])
  const strings = useProductStrings()
  const errorId = `${createUniqueId()}-size-error`
  const [draft, setDraft] = createSignal('')
  const [invalid, setInvalid] = createSignal<string>()
  let unchanged = ''
  let submitted: string | undefined
  const restore = () => {
    submitted = undefined
    unchanged =
      typeof local.value === 'number'
        ? formatByteSize(local.value, 'GB')
        : (local.value ?? '')
    setDraft(unchanged)
    setInvalid(undefined)
  }
  createEffect(
    on(
      () => [local.value, local.disabled],
      () => {
        if (
          submitted !== undefined &&
          (local.disabled ||
            local.error ||
            parseByteSize(submitted) === local.value)
        )
          return
        restore()
      },
    ),
  )
  createEffect(
    on(
      () => local.error,
      (error) => {
        if (error && submitted !== undefined) {
          unchanged = submitted
          setDraft(submitted)
        }
        setInvalid(error)
      },
    ),
  )
  const commit = () => {
    if (local.disabled || draft() === unchanged) return
    const bytes = parseByteSize(draft())
    if (bytes === undefined) {
      if (props.allowExpressions) {
        const expression = draft().trim() || undefined
        submitted = draft()
        unchanged = expression ?? ''
        setDraft(unchanged)
        setInvalid(undefined)
        if (expression !== props.value) props.onCommit(expression)
        return
      }
      setInvalid(strings.byteSizeInvalid)
      return
    }
    if (bytes < (local.minimum ?? 0)) {
      setInvalid(
        strings.byteSizeMinimum.replace(
          '{size}',
          formatByteSize(local.minimum ?? 0),
        ),
      )
      return
    }
    submitted = draft()
    unchanged = formatByteSize(bytes, 'GB')
    setDraft(unchanged)
    setInvalid(undefined)
    if (bytes !== local.value) local.onCommit(bytes)
  }
  const error = () => invalid()
  return (
    <div class="dinkster-stack">
      <ProductTextInput
        {...input}
        disabled={local.disabled}
        value={draft()}
        aria-invalid={error() ? 'true' : local['aria-invalid']}
        aria-describedby={
          [local['aria-describedby'], error() ? errorId : undefined]
            .filter(Boolean)
            .join(' ') || undefined
        }
        onInput={(event) => {
          setDraft(event.currentTarget.value)
          setInvalid(undefined)
        }}
        onBlur={commit}
        onKeyDown={(event) => {
          if (event.isComposing) return
          if (event.key === 'Enter') {
            event.preventDefault()
            commit()
          } else if (event.key === 'Escape') {
            event.preventDefault()
            event.stopPropagation()
            restore()
          }
        }}
      />
      <Show when={error()}>
        {(message) => (
          <p id={errorId} class="dinkster-field-error" role="alert">
            <ProductIcon icon={CircleAlert} />
            {message()}
          </p>
        )}
      </Show>
    </div>
  )
}
