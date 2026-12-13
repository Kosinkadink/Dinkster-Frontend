import { createSignal, Show } from 'solid-js'
import {
  createProductSuggestionInteraction,
  ProductField,
  ProductSection,
  ProductSelect,
  ProductSuggestions,
  ProductTextInput,
  type ProductSuggestionItem,
  type ProductSuggestionsState,
} from '../src/index.js'

const examples = [
  { value: 'ready', label: 'Ready' },
  { value: 'selected', label: 'Selected row' },
  { value: 'long', label: 'Long list' },
  { value: 'loading', label: 'Loading' },
  { value: 'empty', label: 'Empty' },
  { value: 'error', label: 'Error' },
]
const items: readonly ProductSuggestionItem[] = [
  { id: 'portrait', label: 'Portrait lighting', detail: 'Embedding' },
  { id: 'landscape', label: 'Quiet landscape', detail: 'LoRA' },
  { id: 'long', label: 'A long suggestion name that wraps inside a narrow suggestion list', detail: 'Provider extension' },
]
const longItems = Array.from({ length: 40 }, (_, index) => ({
  id: `embedding-${index}`,
  label: `Portrait lighting ${index + 1}`,
  detail: 'Embedding',
}))

export function SuggestionsGallery() {
  const [example, setExample] = createSignal('ready')
  const [anchor, setAnchor] = createSignal<HTMLInputElement>()
  const [open, setOpen] = createSignal(false)
  const [value, setValue] = createSignal('embedding:')
  const interaction = createProductSuggestionInteraction<ProductSuggestionItem>()
  const state = (): ProductSuggestionsState<ProductSuggestionItem> => {
    if (example() === 'loading') return { status: 'loading' }
    if (example() === 'empty') return { status: 'empty' }
    if (example() === 'error') return { status: 'error', message: 'Suggestions could not be loaded.' }
    return { status: 'ready', items: example() === 'long' ? longItems : items }
  }
  const currentItems = () => {
    const current = state()
    return current.status === 'ready' ? current.items : []
  }
  const accept = (item: ProductSuggestionItem) => { setValue(item.label); setOpen(false) }
  const show = () => {
    interaction.activate(example() === 'selected' ? 1 : 0)
    setOpen(true)
  }
  return <ProductSection title="Text suggestions">
    <p class="dinkster-description">The list leaves focus and typing in the field. Use Up/Down, Enter/Tab or Escape, or choose a row with the pointer. Resize the window to inspect narrow wrapping.</p>
    <ProductField label="Example">
      {(attributes) => <ProductSelect {...attributes} value={example()} options={examples} onChange={(next) => { setExample(next); setOpen(false) }} />}
    </ProductField>
    <ProductField label="Prompt">
      {(attributes) => <ProductTextInput
        {...attributes}
        ref={setAnchor}
        value={value()}
        role="combobox"
        aria-autocomplete="list"
        aria-expanded={open()}
        aria-controls={open() ? interaction.listboxId : undefined}
        aria-activedescendant={open() ? interaction.activeOptionId(currentItems()) : undefined}
        aria-describedby={open() ? interaction.statusId : undefined}
        onFocus={show}
        onClick={show}
        onInput={(event) => { setValue(event.currentTarget.value); show() }}
        onKeyDown={(event) => { if (open()) interaction.onKeyDown(event, currentItems(), event.currentTarget, accept, () => setOpen(false)) }}
      />}
    </ProductField>
    <Show when={open() && anchor()}>{(control) => <ProductSuggestions
      ariaLabel="Text suggestions"
      anchor={control()}
      state={state()}
      interaction={interaction}
      onAccept={accept}
    />}</Show>
  </ProductSection>
}
