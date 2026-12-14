import { For, Show, createSignal } from 'solid-js'
import { ProductButton, ProductProblems, type ProductProblemBlock, ProductScrollbar } from '../src/index.js'
import Check from 'lucide-solid/icons/check'
import Play from 'lucide-solid/icons/play'

function ProblemsExample(props: { width: 'compact' | 'wide'; state: 'fixable' | 'declared' | 'mixed' | 'empty' | 'many' | 'checking' | 'shared' | 'unknown' | 'storage' | 'restored' | 'missing'
    | 'partner'
}) {
  const [fixed, setFixed] = createSignal<ReadonlySet<string>>(new Set())
  const [lastAction, setLastAction] = createSignal('')
  const [runRequests, setRunRequests] = createSignal(0)
  const examples = (): readonly ProductProblemBlock[] => [
    {
      key: 'item', title: 'Get item', lines: [{
        key: 'item', kind: 'warning', rowName: 'item', message: 'Only 4 items are known.',
        actions: [{ id: 'fix', label: 'Use the last item', icon: Check }],
      }],
    },
    {
      key: 'sampler', title: 'Sampler', context: 'in Upscale stage', lines: [
        ...(props.state === 'mixed' ? [{ key: 'count', kind: 'error' as const, rowName: 'count', message: 'Count must be even.', actions: [] }] : []),
        {
          key: 'steps', kind: 'warning', rowName: 'steps', message: 'Stored value 12000 is outside 1 to 10000.',
          actions: [{ id: 'fix', label: 'Use 10000', icon: Check }],
        },
        {
          key: 'cfg', kind: 'warning', rowName: 'cfg', message: 'Stored value 40 is outside 0 to 30.',
          actions: [{ id: 'fix', label: 'Use 30', icon: Check }],
        },
      ],
    },
  ]
  const many = (): readonly ProductProblemBlock[] => Array.from({ length: 86 }, (_, index) => ({
    key: `node-${index}`, title: `Sampler ${index + 1}`, context: index % 2 === 0 ? 'in Upscale stage' : 'in Image preparation',
    lines: [{ key: `steps-${index}`, kind: 'warning', rowName: 'steps',
      message: index % 3 === 0 ? 'Stored value 12000 is outside 1 to 10000. Check the saved value before running this node.' : 'Stored value 12000 is outside 1 to 10000.',
      actions: [{ id: 'fix', label: 'Use 10000', icon: Check }] }],
  }))
  const installing = () => props.state === 'shared' || props.state === 'unknown'
  const recovery = () => props.state === 'storage' || props.state === 'restored' || props.state === 'missing'
  const blocks = (): readonly ProductProblemBlock[] =>
    props.state === 'partner'
      ? [
          {
            key: 'paid-loop',
            group: 'stops',
            title: 'Nano Banana',
            lines: [
              {
                key: 'paid-count',
                kind: 'error',
                wrap: true,
                message:
                  "This loop's length is only known during the run, so the number of paid calls has no limit.",
                actions: [
                  { id: 'run-anyway', label: 'Run anyway', icon: Play },
                ],
              },
            ],
          },
          {
            key: 'paid-model',
            group: 'stops',
            title: 'Seedream 4',
            lines: [
              {
                key: 'paid-selector',
                kind: 'error',
                wrap: true,
                message:
                  "Its model comes from another node's result, so what it would pay for is not known before the run.",
                actions: [],
              },
            ],
          },
        ]
      : recovery() ? [{
    key: 'recovery', group: 'dinkster', title: '', notice: true, lines: [{
      key: 'recovery', kind: 'warning' as const,
      message: props.state === 'storage'
        ? 'This browser has no room left to keep unsaved changes to MinimaxH3Anim. Save it to keep them.'
        : props.state === 'restored' ? 'This is MinimaxH3Anim as it was at 14:32. Changes made after that were not kept by the browser.'
          : 'The browser could not keep MinimaxH3Anim. Open the file again.',
      actions: props.state === 'storage' ? [{ id: 'save', label: 'Save' }] : [],
    }],
  }] : installing() ? [{ key: 'pack', group: 'packs', title: 'ControlNet preprocessors', lines: [{
    key: 'pack', kind: 'warning' as const, message: '2 nodes need it', actions: [],
  }] }] : props.state === 'checking' ? [{ key: 'project', group: 'dinkster', title: 'Project', lines: [{
    key: 'project-check', kind: 'warning' as const, working: true,
    message: 'Checking which node packs this project needs', actions: [],
  }] }] : props.state === 'empty' ? [] : (props.state === 'declared' ? [{
    key: 'resize', title: 'Resize image', lines: [{
      key: 'width', kind: 'warning' as const, rowName: 'width', message: 'Width exceeds the supported range.',
      actions: [{ id: 'fix', label: 'Fix', description: 'Use the project defaults.\nKeeps the field inside its range.' }],
    }, {
      key: 'height', kind: 'warning' as const, rowName: 'height', message: 'Height exceeds the supported range.',
      actions: [{ id: 'fix', label: 'Use 512', description: 'Keeps the height inside its range.' }],
    }],
  }] : props.state === 'many' ? many() : examples())
    .map((block) => ({ ...block, group: 'stops', lines: block.lines.filter((line) => !fixed().has(line.key)) }))
    .filter((block) => block.lines.length > 0)
    .sort((a, b) => Number(b.lines.some((line) => line.kind === 'error')) - Number(a.lines.some((line) => line.kind === 'error')))
  const fixAll = () => props.state !== 'storage' && blocks().length > 0 && blocks().every((block) => block.lines.every((line) => line.actions.length > 0))
    ? { label: 'Fix all', run: () => {
      const keys = blocks().flatMap((block) => block.lines.map((line) => line.key))
      setFixed((current) => new Set([...current, ...keys]))
    } } : undefined
  return <><figure class="dinkster-canvas-example dinkster-problems-gallery" data-width={props.width} data-state={props.state} data-testid={`problems-${props.state}-${props.width}`}>
    <ProductProblems label="Problems" emptyLabel="No problems in this workflow"
      groups={[{ key: 'stops', title: 'Stops Run', kind: 'error' }, { key: 'dinkster', title: 'Problems with Dinkster', kind: 'info' }, { key: 'packs', title: 'Packs not installed' }]}
      showOnCanvasLabel="Show on canvas" copyDetailsLabel="Copy details" blocks={blocks()} fixAll={fixAll()}
      details={() => <Show when={installing()}><div class="dinkster-problem-details">
        <p>{props.state === 'unknown' ? "Installing it changes this project's environment. Other projects may use the same environment."
          : 'Installing it changes the environment that Film and Shorts also use.'}</p>
        <div class="dinkster-actions">
          <ProductButton density="panel" fill="solid" onClick={() => setLastAction('Installed')}>Install</ProductButton>
          <ProductButton density="panel" onClick={() => setLastAction('Installed separately')}>Install separately</ProductButton>
        </div>
        <p>Install separately gives this project its own environment. The shared environment stays as it is.</p>
      </div></Show>}
      onActivate={(block) => setLastAction(`Showing ${block.title}`)}
      onCopyDetails={(block) => { void navigator.clipboard.writeText(JSON.stringify(block)); setLastAction(`Copied ${block.title}`) }}
      onAction={(_block, line, action) => {
            if (action === 'run-anyway') {
              setLastAction(
                `Run requested ${setRunRequests((count) => count + 1)}`,
              )
              return
            }
            setFixed((current) => new Set([...current, line.key])); if (props.state === 'storage') setLastAction('Saved') }} />
    <figcaption class="dinkster-metadata">{props.width === 'compact' ? '300' : '520'} px. {props.state === 'fixable'
      ? 'All problems have a fix.'
      : props.state === 'declared' ? 'Declared fixes keep short buttons; full labels and explanations open from the info icon.'
      : props.state === 'mixed' ? 'An error without a fix comes first; Fix all is absent.'
        : props.state === 'many' ? '86 problem lines. Scroll inside the group to reach later problems.'
        : props.state === 'checking' ? 'A working line keeps its place without offering another action.'
        : props.state === 'partner'
                      ? 'A paid-call exception requests one run without changing either problem. This gallery does not start a run.'
                      : recovery() ? 'A recovery notice stays readable in full without a node menu.'
        : installing() ? 'The install choice stays below the pack line.' : 'No problems in the workflow.'}
      <Show when={lastAction()}>{(action) => (
              <>
                {' '}
                <span role="status">{action()}</span>
              </>
            )}</Show>
    </figcaption>
  </figure><ProductScrollbar /></>
}

export function ProblemsGallery() {
  return <For each={['compact', 'wide'] as const}>{(width) => <For each={['fixable', 'declared', 'mixed', 'empty', 'many', 'checking', 'shared', 'unknown', 'storage', 'restored', 'missing',
              'partner',
            ] as const}>
    {(state) => <ProblemsExample width={width} state={state} />}
  </For>}</For>
}
