import { Show, createSignal } from 'solid-js'
import { ProductNumberInput } from '../../app/src/ProductNumberInput.js'
import { ProductSelect as AppProductSelect } from '../../app/src/ProductSelect.js'
import {
  CanvasRowList,
  ProductButton,
  ProductDialog,
  ProductField,
  ProductForm,
  ProductLink,
  ProductSelect,
  ProductSection,
  ProductTextInput,
} from '../src/index.js'

const options = [
  { value: 'auto', label: 'Automatic' },
  { value: 'unavailable', label: 'Unavailable runtime', disabled: true },
  { value: 'cpu', label: 'CPU' },
  { value: 'gpu', label: 'GPU' },
]

export function SelectGallery() {
  const [value, setValue] = createSignal('auto')
  const [dialog, setDialog] = createSignal(false)
  const [submitted, setSubmitted] = createSignal('')
  const [version, setVersion] = createSignal('main')
  const [appValue, setAppValue] = createSignal('0')
  const [colors, setColors] = createSignal(['red', 'blue'])
  const [refreshState, setRefreshState] = createSignal<
    'ready' | 'pending' | 'error'
  >('ready')
  const refresh = () => ({
    label: 'Refresh',
    pendingLabel: 'Refreshing...',
    errorLabel: 'Could not refresh',
    pending: refreshState() === 'pending',
    error: refreshState() === 'error',
    onRefresh: () => setRefreshState('pending'),
  })
  const [highlight, setHighlight] = createSignal(0)
  const [canvasOpen, setCanvasOpen] = createSignal(false)
  const longOptions = Array.from({ length: 80 }, (_, index) => ({
    value: String(index),
    label: `Environment ${String(index + 1).padStart(2, '0')}`,
  }))
  return (
    <>
      <ProductSection title="Dropdowns">
        <ProductField
          label="Runtime"
          description="The check marks the saved value; the highlight is the keyboard candidate."
        >
          {(attributes) => (
            <ProductSelect
              {...attributes}
              name="runtime"
              value={value()}
              onChange={setValue}
              options={options}
            />
          )}
        </ProductField>
        <ProductField label="Unavailable runtime">
          {(attributes) => (
            <ProductSelect
              {...attributes}
              value="cpu"
              disabled
              options={options}
            />
          )}
        </ProductField>
        <ProductField label="Invalid runtime" error="Choose a runtime.">
          {(attributes) => (
            <ProductSelect
              {...attributes}
              value=""
              options={[
                { value: '', label: 'Choose a runtime', disabled: true },
                ...options,
              ]}
            />
          )}
        </ProductField>
        <ProductField label="Long list">
          {(attributes) => (
            <ProductSelect
              {...attributes}
              options={Array.from({ length: 24 }, (_, index) => ({
                value: String(index),
                label: `Environment ${String(index + 1).padStart(2, '0')} - shared production runtime`,
              }))}
            />
          )}
        </ProductField>
        <ProductButton onClick={() => setDialog(true)}>
          Open dropdown dialog
        </ProductButton>
        <ProductField
          label="Version"
          description="Choose a branch or tag, or type a commit."
        >
          {(attributes) => (
            <ProductSelect
              {...attributes}
              editable
              name="version"
              value={version()}
              onChange={setVersion}
              options={[
                { value: 'main', label: 'main' },
                { value: 'release-next', label: 'release-next' },
                { value: 'v2.3.1', label: 'v2.3.1' },
              ]}
            />
          )}
        </ProductField>
        <ProductLink href="#field-alignment">
          Compare field alignment
        </ProductLink>
      </ProductSection>
      <ProductSection title="Several choices">
        <ProductField
          label="Colors"
          description="Each click saves one change. Escape or clicking away closes the list."
        >
          {(attributes) => (
            <ProductSelect
              {...attributes}
              options={['red', 'green', 'blue'].map((value) => ({
                value,
                label: value,
              }))}
              selectedValues={colors()}
              placeholder="No selections"
              onSelect={(value) =>
                setColors((current) =>
                  current.includes(value)
                    ? current.filter((item) => item !== value)
                    : [...current, value],
                )
              }
            />
          )}
        </ProductField>
      </ProductSection>
      <ProductSection title="Refreshable choices">
        <ProductField label="Server runtime">
          {(attributes) => (
            <ProductSelect
              {...attributes}
              options={options}
              value={value()}
              onChange={setValue}
              refresh={refresh()}
            />
          )}
        </ProductField>
        <ProductField label="Server colors">
          {(attributes) => (
            <ProductSelect
              {...attributes}
              options={['red', 'green', 'blue'].map((value) => ({
                value,
                label: value,
              }))}
              selectedValues={colors()}
              refresh={refresh()}
              onSelect={(value) =>
                setColors((current) =>
                  current.includes(value)
                    ? current.filter((item) => item !== value)
                    : [...current, value],
                )
              }
            />
          )}
        </ProductField>
        <div class="dinkster-actions">
          <ProductButton onClick={() => setRefreshState('ready')}>
            Complete refresh
          </ProductButton>
          <ProductButton onClick={() => setRefreshState('error')}>
            Fail refresh
          </ProductButton>
        </div>
      </ProductSection>
      <ProductSection title="Scrollable candidates">
        <ProductField label="App environment">
          {(attributes) => (
            <AppProductSelect
              id={attributes.id}
              selectedId={appValue()}
              onSelect={(option) => setAppValue(option.id)}
              options={longOptions.map((option) => ({
                ...option,
                id: option.value,
              }))}
            />
          )}
        </ProductField>
        <ProductButton onClick={() => setCanvasOpen(!canvasOpen())}>
          Toggle canvas list
        </ProductButton>
        <Show when={canvasOpen()}>
          <CanvasRowList
            rowWidth={300}
            place="right"
            label="Canvas environment"
            inputLabel="Canvas environment"
            query=""
            onQuery={() => undefined}
            options={longOptions.map((option) => ({
              key: option.value,
              label: option.label,
            }))}
            highlight={highlight()}
            onHighlight={setHighlight}
            onKeyDown={(event) => {
              if (event.key === 'End') {
                event.preventDefault()
                setHighlight(longOptions.length - 1)
              } else if (event.key === 'Home') {
                event.preventDefault()
                setHighlight(0)
              } else if (event.key === 'ArrowDown') {
                event.preventDefault()
                setHighlight((index) =>
                  Math.min(index + 1, longOptions.length - 1),
                )
              } else if (event.key === 'ArrowUp') {
                event.preventDefault()
                setHighlight((index) => Math.max(index - 1, 0))
              }
            }}
          />
        </Show>
      </ProductSection>
      {dialog() && (
        <ProductDialog
          title="Runtime choice"
          onDismiss={() => setDialog(false)}
        >
          <ProductForm
            initialValues={{ runtime: value() }}
            onSave={async (values) => {
              setSubmitted(values.runtime)
            }}
          >
            {(form) => (
              <ProductField label="Dialog runtime">
                {(attributes) => (
                  <ProductSelect
                    {...attributes}
                    name="runtime"
                    value={form.values().runtime}
                    onChange={(runtime) => form.setValue('runtime', runtime)}
                    options={options}
                  />
                )}
              </ProductField>
            )}
          </ProductForm>
          <p role="status">
            {submitted() ? `Saved ${submitted()}` : 'No submission'}
          </p>
        </ProductDialog>
      )}
    </>
  )
}

export function FieldAlignmentGallery() {
  const [choice, setChoice] = createSignal('models')
  const [number, setNumber] = createSignal<number | string>(128)
  const choices = [
    { value: 'models', label: 'Models' },
    { value: 'renders', label: 'Renders' },
  ]
  return (
    <ProductSection
      title="Field alignment"
      description="Form values share one left inset; arrows and number buttons keep their own space at the right."
    >
      <ProductField label="Dropdown">
        {(attributes) => (
          <ProductSelect
            {...attributes}
            value={choice()}
            options={choices}
            onChange={setChoice}
          />
        )}
      </ProductField>
      <ProductField label="Text field">
        {(attributes) => <ProductTextInput {...attributes} value="Models" />}
      </ProductField>
      <ProductField label="Password field">
        {(attributes) => (
          <ProductTextInput {...attributes} type="password" value="Models" />
        )}
      </ProductField>
      <ProductField label="Number field">
        {(attributes) => (
          <ProductNumberInput
            id={attributes.id}
            value={number()}
            min={0}
            max={1024}
            integer
            onInput={setNumber}
          />
        )}
      </ProductField>
      <div class="dinkster-actions">
        <ProductLink href="#field-alignment">App density</ProductLink>
        <ProductLink href="#site-field-alignment">Site density</ProductLink>
      </div>
    </ProductSection>
  )
}
