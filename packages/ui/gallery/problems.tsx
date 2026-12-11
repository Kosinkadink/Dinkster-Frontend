import { For, Show, createSignal } from 'solid-js'
import { ProductProblems, type ProductProblemBlock, ProductScrollbar } from '../src/index.js'
import Check from 'lucide-solid/icons/check'

function ProblemsExample(props: { width: 'compact' | 'wide'; state: 'fixable' | 'mixed' | 'empty' | 'many' | 'checking' }) {
  const [scope, setScope] = createSignal<'workflow' | 'selection'>('workflow')
  const [fixed, setFixed] = createSignal<ReadonlySet<string>>(new Set())
  const [lastAction, setLastAction] = createSignal('')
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
  const blocks = () => props.state === 'checking' ? [{ key: 'project', title: 'Project', lines: [{
    key: 'project-check', kind: 'warning' as const, working: true,
    message: 'Checking which node packs this project needs', actions: [],
  }] }] : props.state === 'empty' ? [] : (props.state === 'many' ? many() : examples())
    .filter((block) => scope() === 'workflow' || block.key === 'sampler')
    .map((block) => ({ ...block, group: 'stops', lines: block.lines.filter((line) => !fixed().has(line.key)) }))
    .filter((block) => block.lines.length > 0)
    .sort((a, b) => Number(b.lines.some((line) => line.kind === 'error')) - Number(a.lines.some((line) => line.kind === 'error')))
  const fixAll = () => blocks().length > 0 && blocks().every((block) => block.lines.every((line) => line.actions.length > 0))
    ? { label: 'Fix all', run: () => {
      const keys = blocks().flatMap((block) => block.lines.map((line) => line.key))
      setFixed((current) => new Set([...current, ...keys]))
    } } : undefined
  return <><figure class="dinkster-canvas-example dinkster-problems-gallery" data-width={props.width} data-state={props.state} data-testid={`problems-${props.state}-${props.width}`}>
    <ProductProblems label="Problems scope" scope={scope()} workflowLabel="Workflow" selectionLabel="Selection"
      emptyLabel={scope() === 'workflow' ? 'No problems in this workflow' : 'No problems in the selection'}
      groups={[{ key: 'stops', title: 'Stops Run', kind: 'error' }]}
      showOnCanvasLabel="Show on canvas" copyDetailsLabel="Copy details" blocks={blocks()} fixAll={fixAll()}
      onScopeChange={setScope} onActivate={(block) => setLastAction(`Showing ${block.title}`)}
      onCopyDetails={(block) => { void navigator.clipboard.writeText(JSON.stringify(block)); setLastAction(`Copied ${block.title}`) }}
      onAction={(_block, line) => setFixed((current) => new Set([...current, line.key]))} />
    <figcaption class="dinkster-metadata">{props.width === 'compact' ? '300' : '520'} px. {props.state === 'fixable'
      ? 'All problems have a fix. Selection shows only Sampler.'
      : props.state === 'mixed' ? 'An error without a fix comes first; Fix all is absent.'
        : props.state === 'many' ? '86 problem lines. Scroll inside the group to reach later problems.'
        : props.state === 'checking' ? 'A working line keeps its place without offering another action.' : 'No problems in either scope.'}
      <Show when={lastAction()}>{(action) => <span role="status">{action()}</span>}</Show>
    </figcaption>
  </figure><ProductScrollbar /></>
}

export function ProblemsGallery() {
  return <For each={['compact', 'wide'] as const}>{(width) => <For each={['fixable', 'mixed', 'empty', 'many', 'checking'] as const}>
    {(state) => <ProblemsExample width={width} state={state} />}
  </For>}</For>
}
