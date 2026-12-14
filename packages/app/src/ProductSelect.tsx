import { createMemo, type ComponentProps, type JSX } from 'solid-js'
import { ProductSelect as SharedSelect } from '@dinkster/ui'

export interface ProductSelectOption<T> {
  readonly id: string
  readonly label: string
  readonly labelContent?: JSX.Element
  readonly path?: string
  readonly value: T
  readonly disabled?: boolean
}

/** Adapt application values to the shared select's stable string identities. */
export function ProductSelect<T>(props: {
  readonly options: readonly ProductSelectOption<T>[]
  readonly selectedId: string
  readonly selectedLabel?: JSX.Element
  readonly onSelect?: (option: ProductSelectOption<T>) => void
  readonly onReselect?: () => void
  readonly onSelectAsync?: (option: ProductSelectOption<T>, stillWanted: () => boolean) => Promise<boolean>
  readonly onOpen?: ((stillWanted: () => boolean) => void) | undefined
  readonly refresh?: ComponentProps<typeof SharedSelect>['refresh']
  readonly id?: string
  readonly context?: string
  readonly testId?: string
  readonly ariaLabel?: string
  readonly ariaLabelledBy?: string
  readonly ariaDescribedBy?: string | undefined
  readonly ariaInvalid?: boolean
  readonly disabled?: boolean
  readonly dataAttributes?: Readonly<Record<`data-${string}`, string | undefined>>
  readonly onFocus?: JSX.EventHandlerUnion<HTMLButtonElement, FocusEvent>
  readonly onPointerDown?: JSX.EventHandlerUnion<HTMLButtonElement, PointerEvent>
}) {
  const byId = createMemo(() => new Map(props.options.map((option) => [option.id, option])))
  return <SharedSelect
    {...props.dataAttributes}
    id={props.id}
    data-select-context={props.context}
    data-testid={props.testId}
    data-selected-id={props.selectedId}
    aria-label={props.ariaLabel}
    aria-labelledby={props.ariaLabelledBy}
    aria-describedby={props.ariaDescribedBy}
    aria-invalid={props.ariaInvalid ? 'true' : undefined}
    disabled={props.disabled}
    onFocus={props.onFocus}
    onPointerDown={props.onPointerDown}
    onOpen={props.onOpen}
    refresh={props.refresh}
    value={props.selectedId}
    selectedLabel={props.selectedLabel}
    options={props.options.map((option) => ({ value: option.id, label: option.label, labelContent: option.labelContent, ...(option.path === undefined ? {} : { path: option.path }), disabled: option.disabled === true }))}
    onSelect={(id) => {
      if (id === props.selectedId) props.onReselect?.()
      else if (!props.onSelectAsync) props.onSelect?.(byId().get(id)!)
    }}
    onSelectAsync={props.onSelectAsync ? (id, current) => props.onSelectAsync!(byId().get(id)!, current) : undefined}
  />
}
