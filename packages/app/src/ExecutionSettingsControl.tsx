import { For, Show, createMemo, createSignal, createUniqueId, onCleanup } from 'solid-js'
import { Portal } from 'solid-js/web'
import Check from 'lucide-solid/icons/check'
import SlidersHorizontal from 'lucide-solid/icons/sliders-horizontal'
import { executionRoles } from '@dinkster/core'
import { ProductButton, ProductCheckbox, ProductDialog, ProductLoading, ProductRadio, ProductSection } from '@dinkster/ui'
import type { AppState, Tab } from './app-state.js'
import { executionRows, type ExecutionBypass, type ExecutionSettingsInput } from './execution-settings.js'
import { useAppMessage } from './locale.js'
import { useSignal } from './solid-adapter.js'
import { WORKFLOW_PRIORITY_READERS } from './workflow-thread.js'
import { WorkflowViewWorker } from './workflow-view-worker.js'
import { usedSchemasForMap } from './workflow-worker-snapshot.js'

const modeOf = (value: ExecutionBypass) => value === undefined ? 'workflow' : value === 'local' ? 'local' : 'review'

export function ExecutionSettingsControl(props: { app: AppState; tab: Tab }) {
  const message = useAppMessage()
  const { app } = props
  const changes = useSignal(app.executionSettings.changed)
  const backends = useSignal(app.backendsTick)
  const backend = createMemo(() => (backends(), app.backendForTab(props.tab)))
  const registry = createMemo(() => useSignal(backend().registry))
  const doc = createMemo(() => useSignal(props.tab.store.document))
  const input = createMemo(() => {
    const catalog = registry()()
    if (!catalog) return
    const document = doc()()
    const schemas = usedSchemasForMap(document, catalog.schemas, app.virtualNodeSchemas())
    if ([...schemas.values()].some(schema => executionRoles.some(role => schema.editorRole === role))) return { document, schemas }
  })
  const choice = () => (changes(), app.executionSettings.get(props.tab, backend()))
  const [editing, setEditing] = createSignal<ExecutionSettingsInput>()
  const close = () => setEditing(undefined)
  return <Show when={input()}>{current => <>
    <ProductButton icon={SlidersHorizontal} onClick={() => setEditing(current())} data-testid="execution-settings"
      labels={[message('executionSettings.title'), message('executionSettings.localActive'), message('executionSettings.reviewActive')]}>
      {message(choice() === undefined ? 'executionSettings.title' : choice() === 'local' ? 'executionSettings.localActive' : 'executionSettings.reviewActive')}
    </ProductButton>
    <Show when={editing() === current() && editing()} keyed>{snapshot => <Portal>
      <ExecutionDialog app={app} input={snapshot} initial={choice()} close={close}
        apply={value => { app.executionSettings.set(props.tab, backend(), value); close() }} />
    </Portal>}</Show>
  </>}</Show>
}

function ExecutionDialog(props: {
  app: AppState; input: ExecutionSettingsInput; initial: ExecutionBypass; close: () => void; apply: (value: ExecutionBypass) => void
}) {
  const message = useAppMessage()
  const initial = props.initial
  const groupName = createUniqueId()
  const [mode, setMode] = createSignal(modeOf(initial))
  const [unchecked, setUnchecked] = createSignal(new Set(initial === 'local' ? [] : initial))
  const [tick, refresh] = createSignal(0)
  const reader = new WorkflowViewWorker(undefined, executionRows, () => refresh(n => n + 1), {
    thread: { pool: props.app.workflowThreads, kind: 'executionSettings', priority: WORKFLOW_PRIORITY_READERS },
  })
  onCleanup(() => reader.dispose())
  const rows = createMemo(() => {
    tick()
    return reader.snapshot('review', props.input, '').result
  })
  const dirty = () => mode() !== modeOf(initial) || (mode() === 'review' && Array.isArray(initial) &&
    (unchecked().size !== initial.length || initial.some(key => !unchecked().has(key))))
  return <ProductDialog title={message('executionSettings.title')} onDismiss={props.close}
    action={<ProductButton icon={Check} fill="solid" intent="add" disabled={!dirty() || (mode() !== 'workflow' && !rows()?.length)}
      onClick={() => props.apply(mode() === 'workflow' ? undefined : mode() === 'local' ? 'local' : [...unchecked()])}>
      {message('common.apply')}
    </ProductButton>}>
    <p class="dinkster-description">{message('executionSettings.scope')}</p>
    <For each={['workflow', 'local', 'review'] as const}>{value => <ProductRadio name={groupName}
      label={message(`executionSettings.${value}`)} checked={mode() === value} onChange={() => setMode(value)} />}</For>
    <Show when={rows()} fallback={<ProductLoading label={message('execution.scopes.checking')} />}>{list =>
      <Show when={list().length} fallback={<p class="dinkster-description">{message('executionSettings.empty')}</p>}>
        <p class="dinkster-description">{message(`executionSettings.${mode()}Hint`)}</p>
        <Show when={mode() === 'review'}>
          <For each={executionRoles}>{role => {
            const group = list().filter(row => row.role === role)
            return <Show when={group.length}><ProductSection title={message(role)}>
              <Show when={role === 'execution.strategy'}><p class="dinkster-description">{message('executionSettings.mixed')}</p></Show>
              <For each={group}>{row => <ProductCheckbox label={message('executionSettings.row', row)}
                checked={!unchecked().has(row.key)} onChange={event => {
                  const next = new Set(unchecked())
                  if (event.currentTarget.checked) next.delete(row.key)
                  else next.add(row.key)
                  setUnchecked(next)
                }} />}</For>
            </ProductSection></Show>
          }}</For>
        </Show>
      </Show>
    }</Show>
  </ProductDialog>
}
