import { createEffect, createMemo, createSignal, Show } from 'solid-js'
import type { AppLogEntry } from './app-state.js'
import { ActivityLog } from './ActivityLog.js'
import { ExecutionLogPanel, type ExecutionLogPanelProps } from './ExecutionLogPanel.js'
import { ProductSelect } from './ProductSelect.js'
import { useAppMessage } from './locale.js'

export function LogPanel(props: ExecutionLogPanelProps & {
  readonly entries: () => readonly AppLogEntry[]
  readonly dropped?: () => number
  readonly onClear: () => void
  readonly appScopeRequest?: () => number | undefined
}) {
  const message = useAppMessage()
  const [scope, setScope] = createSignal(props.active() === undefined ? 'app' : 'run')
  const selectedKey = createMemo(() => props.active()?.key)
  createEffect(() => setScope(selectedKey() === undefined ? 'app' : 'run'))
  createEffect(() => {
    if (props.filterRequest?.() !== undefined) setScope('run')
  })
  createEffect(() => {
    if (props.appScopeRequest?.() !== undefined) setScope('app')
  })

  const scopeControl = () => <ProductSelect
          testId="log-scope"
          ariaLabel={message('log.field.scope')}
          selectedId={scope()}
          options={[
            { id: 'run', label: message('log.scope.run'), value: 'run' },
            { id: 'app', label: message('log.scope.app'), value: 'app' },
          ]}
          onSelect={(option) => setScope(option.value)}
        />
  return (
    <section class="combined-log" data-testid="log-panel">
      <div class="combined-log-feed" hidden={scope() !== 'app'}>
        <ActivityLog entries={props.entries} {...(props.dropped === undefined ? {} : { dropped: props.dropped })} controls={() => <Show when={scope() === 'app'}>{scopeControl()}</Show>} onClear={props.onClear} />
      </div>
      <div class="combined-log-feed" hidden={scope() !== 'run'}>
        <ExecutionLogPanel {...props} scopeControl={() => <Show when={scope() === 'run'}>{scopeControl()}</Show>} />
      </div>
    </section>
  )
}
