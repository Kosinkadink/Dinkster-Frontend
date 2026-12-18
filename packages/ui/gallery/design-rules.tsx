import { For, Show, createSignal, type JSX } from 'solid-js'
import { Plus, Repeat, Settings, Star, LayoutGrid, NotebookPen } from 'lucide-solid'
import {
  CanvasRowField,
  CanvasSidePart,
  ProductButton,
  ProductCopyButton,
  ProductDialog,
  ProductDisclosure,
  ProductFullPath,
  ProductIconButton,
  ProductLoading,
  ProductNumberInput,
  ProductPanelMessage,
  ProductProblems,
  ProductRetryButton,
  ProductSearchInput,
  ProductSelect,
  ProductSwitch,
  ProductTextInput,
  ProductTextArea,
  ProductResizeHandle,
  copyText,
  type ProductProblemBlock,
} from '../src/index.js'

const folder = '/home/alex/projects/coastal-light/outputs/first-pass/frames/'
const waitForExample = () => new Promise<void>((resolve) => setTimeout(resolve, 1800))

function Example(props: { title: string; rule: string; children: JSX.Element }) {
  return (
    <section>
      <h2 class="dinkster-heading">{props.title}</h2>
      <p class="dinkster-description">{props.rule}</p>
      {props.children}
    </section>
  )
}

function RetryExample(props: { onFailure?: () => void }) {
  const [retrying, setRetrying] = createSignal(false)
  return (
    <>
      <ProductRetryButton
        onClick={async () => {
          setRetrying(true)
          await waitForExample()
          props.onFailure?.()
          setRetrying(false)
        }}
      />
      <span role="status" class="dinkster-visually-hidden">
        {retrying() ? 'Retrying...' : ''}
      </span>
    </>
  )
}

function RunExamples() {
  const [loop, setLoop] = createSignal(true)
  const [failed, setFailed] = createSignal(false)
  return (
    <>
      <Example
        title="Run details"
        rule="Keep names whole. Shorten the value, round pixels and break paths only after a slash. Click the path to copy it."
      >
        <div class="dinkster-rule-rows">
          <div>
            Workflow name{' '}
            <span data-tooltip-label="Coastal light at dawn - panoramic sequence, first pass">
              Coastal light at dawn - panoramic sequence, first pass
            </span>
          </div>
          <div>
            Image size <span>1024 x 768 px</span>
          </div>
          <div>
            Loop preview{' '}
            <ProductIconButton
              label="Loop preview"
              data-tooltip-label=""
              icon={Repeat}
              fill="outline"
              data-toggle=""
              aria-pressed={loop()}
              onClick={() => setLoop(!loop())}
            />
          </div>
          <div>
            Output folder{' '}
            <ProductCopyButton
              label={`Copy ${folder}`}
              labelContent={<ProductFullPath value={folder} />}
              copy={() => copyText(folder)}
            />
          </div>
        </div>
        <p class="dinkster-description">Selection changes the icon and fill. Tab to see the focus ring.</p>
      </Example>
      <Example
        title="Run status"
        rule="Use plain text for an empty list. Keep the warning icon on the first line and Retry in place while it works."
      >
        <ProductPanelMessage tone="empty" message="No runs for this workflow" />
        <ProductLoading label="Loading runs" />
        <ProductPanelMessage
          tone={failed() ? 'error' : 'warning'}
          message={
            failed()
              ? 'The engine still is not responding. Check the connection to this machine.'
              : 'The engine stopped responding. Reconnect to this machine to see the latest runs.'
          }
          action={<RetryExample onFailure={() => setFailed(true)} />}
        />
      </Example>
    </>
  )
}

function Windows() {
  const [window, setWindow] = createSignal<'settings' | 'create' | 'notes'>()
  const [notes, setNotes] = createSignal('Compare the first pass with the morning light.')
  let editor!: HTMLTextAreaElement
  const [section, setSection] = createSignal('Machines')
  const [saving, setSaving] = createSignal(false)
  const [count, setCount] = createSignal(0)
  return (
    <Example
      title="Windows and actions"
      rule="Use at most one bright main action per page, form or window. Only decisions need a footer. Escape closes a list before its window."
    >
      <div class="dinkster-actions">
        <ProductButton density="panel" icon={Settings} onClick={() => setWindow('settings')}>
          Settings
        </ProductButton>
        <ProductButton density="panel" icon={NotebookPen} onClick={() => setWindow('notes')}>
          Notes
        </ProductButton>
        <ProductButton density="panel" intent="add" icon={Plus} onClick={() => setWindow('create')}>
          New workflow
        </ProductButton>
      </div>
      <Show when={window() === 'notes'}>
        <ProductDialog title="Workflow notes" onDismiss={() => setWindow()}>
          <div class="dinkster-resize-example">
            <ProductTextArea
              aria-label="Workflow notes"
              ref={editor}
              value={notes()}
              onInput={(event) => setNotes(event.currentTarget.value)}
            />
            <ProductResizeHandle target={() => editor} label="Resize notes" axis="vertical" />
          </div>
        </ProductDialog>
      </Show>
      <Show when={count()}>
        <span role="status">Created Untitled {count()}</span>
      </Show>
      <Show when={window() === 'settings'}>
        <ProductDialog title="Settings" modalId="rules-settings" onDismiss={() => setWindow()}>
          <ProductSelect
            aria-label="Section"
            value={section()}
            onChange={setSection}
            options={['Machines', 'This engine', 'Supported platforms'].map((label) => ({
              label,
              value: label,
            }))}
          />
          <p>
            {section() === 'Machines'
              ? 'This computer is the machine where your workflows run.'
              : section() === 'This engine'
                ? 'The engine runs workflows on this machine.'
                : 'Windows, macOS and Linux'}
          </p>
        </ProductDialog>
      </Show>
      <Show when={window() === 'create'}>
        <ProductDialog
          title="Create workflow?"
          size="confirmation"
          pending={saving()}
          holdDismissal
          onDismiss={() => setWindow()}
          action={
            <ProductButton
              icon={saving() ? undefined : Plus}
              fill="solid"
              pending={saving()}
              labels={['Create', 'Saving...']}
              onClick={async () => {
                setSaving(true)
                await waitForExample()
                setCount(count() + 1)
                setWindow()
                setSaving(false)
              }}
            >
              {saving() ? 'Saving...' : 'Create'}
            </ProductButton>
          }
        >
          <p>Add Untitled {count() + 1} to this example project?</p>
        </ProductDialog>
      </Show>
    </Example>
  )
}

function SearchExample() {
  const [query, setQuery] = createSignal('')
  const [favorites, setFavorites] = createSignal(false)
  const [grid, setGrid] = createSignal(false)
  const matches = () =>
    ['Coastal light', 'Morning fog', 'First pass'].filter(
      (name, i) => (!favorites() || i === 0) && name.toLowerCase().includes(query().toLowerCase()),
    )
  return (
    <Example
      title="Narrow search"
      rule="Name what the search finds. Give it a full line, with filters and view controls below."
    >
      <ProductSearchInput
        aria-label="Search workflows"
        placeholder="Search workflows"
        clearLabel="Clear search"
        value={query()}
        onInput={(event) => setQuery(event.currentTarget.value)}
      />
      <div class="dinkster-actions">
        <ProductButton
          density="panel"
          icon={Star}
          data-toggle=""
          aria-pressed={favorites()}
          onClick={() => setFavorites(!favorites())}
        >
          Favorites
        </ProductButton>
        <ProductIconButton
          label="Grid view"
          icon={LayoutGrid}
          fill="outline"
          data-toggle=""
          aria-pressed={grid()}
          onClick={() => setGrid(!grid())}
        />
      </div>
      <div class="dinkster-rule-results" data-grid={grid()}>
        <For each={matches()} fallback={<ProductPanelMessage tone="empty" message="No matching workflows" />}>
          {(name) => <span>{name}</span>}
        </For>
      </div>
    </Example>
  )
}

function Problems() {
  const [review, setReview] = createSignal<ProductProblemBlock>()
  const [fixed, setFixed] = createSignal<string[]>([])
  const blocks = (): ProductProblemBlock[] => [
    {
      key: 'blur',
      title: 'Blur Image or Mask',
      lines: [
        {
          key: 'radius',
          kind: 'error',
          message: 'Radius must be positive. Choose a value above zero before running this workflow.',
          actions: [{ id: 'review', label: 'Review' }],
        },
        {
          key: 'mask',
          kind: 'error',
          message: 'Connect an image or mask.',
          actions: [{ id: 'review', label: 'Review' }],
        },
      ],
    },
    ...['Pick from Batch', 'unCLIP Conditioning', 'Save Image'].map((title) => ({
      key: title,
      title,
      lines: [
        {
          key: title,
          kind: 'error' as const,
          message: 'An input is missing.',
          actions: [{ id: 'review', label: 'Review' }],
        },
      ],
    })),
  ]
  return (
    <Example
      title="Problems"
      rule="Group by node. Keep joining words small and model names intact. Center each action to the right of its message."
    >
      <ProductProblems
        label="Problems"
        emptyLabel="No problems"
        blocks={blocks().filter((block) => !fixed().includes(block.key))}
        showOnCanvasLabel="Review node"
        copyDetailsLabel="Copy details"
        onActivate={setReview}
        onCopyDetails={(block) => void copyText(block.lines.map((line) => line.message).join('\n'))}
        onAction={(block) => setReview(block)}
      />
      <div class="dinkster-rule-rows">
        <div>
          Three nodes could not load the same model from this machine.
          <RetryExample />
        </div>
        <div>
          <ProductDisclosure title="Affected nodes">
            <For each={['Load Model', 'Load CLIP', 'Load VAE']}>{(name) => <span>{name}</span>}</For>
          </ProductDisclosure>
        </div>
      </div>
      <Show when={review()}>
        {(block) => (
          <ProductDialog
            title={String(block().title)}
            onDismiss={() => setReview()}
            action={
              <ProductButton
                fill="solid"
                onClick={() => {
                  setFixed([...fixed(), block().key])
                  setReview()
                }}
              >
                Mark reviewed
              </ProductButton>
            }
          >
            <For each={block().lines}>{(line) => <p>{String(line.message)}</p>}</For>
          </ProductDialog>
        )}
      </Show>
    </Example>
  )
}

function FieldExample(props: { detached?: boolean }) {
  const [value, setValue] = createSignal('1024')
  const [height, setHeight] = createSignal(0)
  const step = (direction: number) =>
    setValue(String(Math.max(1, Math.round(Number(value()) || 0) + direction)))
  return (
    <div class="dinkster-rule-field" data-detached={props.detached}>
      <CanvasRowField
        label="Width"
        inputLabel="Image width"
        rowWidth={160}
        look="flat-title"
        value={value()}
        unit=" px"
        onInput={setValue}
        inputRef={(input) => input.addEventListener('blur', () => step(0))}
        onKeyDown={(event) => {
          if (event.key === 'Enter') step(0)
          if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
            event.preventDefault()
            step(event.key === 'ArrowUp' ? 1 : -1)
          }
        }}
        onStep={step}
        place={props.detached ? 'above-field' : 'right'}
        sideTop={props.detached ? -height() - 8 : 0}
        {...(props.detached ? { sideLeft: 0 } : {})}
        onSideSize={(size) => setHeight(size.height)}
        side={
          <CanvasSidePart
            facts={[
              { key: 'Minimum', value: '1' },
              { key: 'Step', value: '1' },
              { key: 'Default', value: '512' },
            ]}
          />
        }
      />
    </div>
  )
}

function EngineControls() {
  const [fp8, setFp8] = createSignal(true)
  const [jobs, setJobs] = createSignal('2')
  const [level, setLevel] = createSignal('Info')
  const [name, setName] = createSignal('Studio')
  return (
    <Example
      title="This engine"
      rule="Control samples only. The settings groups and the appearance of locked values are still under review."
    >
      <div class="dinkster-rule-rows">
        <div>
          Log level{' '}
          <ProductSelect
            aria-label="Log level"
            value={level()}
            onChange={setLevel}
            options={['Info', 'Warning', 'Error'].map((label) => ({
              label,
              value: label,
            }))}
          />
        </div>
        <div>
          Job limit{' '}
          <ProductNumberInput
            ariaLabel="Job limit"
            value={jobs()}
            integer
            min={1}
            step={1}
            onCommit={setJobs}
          />
        </div>
        <div>
          Machine name{' '}
          <ProductTextInput
            aria-label="Machine name"
            value={name()}
            onInput={(event) => setName(event.currentTarget.value)}
          />
        </div>
        <div>
          FP8 <ProductSwitch label="FP8" checked={fp8()} onChange={setFp8} />
        </div>
      </div>
    </Example>
  )
}

export function DesignRulesGallery() {
  return (
    <main class="dinkster-rule-gallery">
      <header>
        <h1 class="dinkster-title">Dinkster design rules</h1>
        <p>
          Try the shared controls. Changes stay on this page. Each filled section has one layer, with dividers
          only between rows.
        </p>
      </header>
      <RunExamples />
      <Windows />
      <SearchExample />
      <Problems />
      <Example
        title="Editing a number"
        rule="Keep the field open as you step. Join its facts on the side, even if they cover another row. When neither side fits, leave a gap above the field."
      >
        <strong>Joined</strong>
        <FieldExample />
        <strong>Detached</strong>
        <FieldExample detached />
      </Example>
      <header>
        <h2 class="dinkster-title">Still under review</h2>
        <p>The window frame is approved. Painter contents are separate.</p>
      </header>
      <EngineControls />
    </main>
  )
}
