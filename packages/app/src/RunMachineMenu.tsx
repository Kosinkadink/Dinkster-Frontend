import { Show, createMemo, onCleanup, onMount } from 'solid-js'
import { occurrenceKey, parseOccurrenceKey, type Occurrence } from '@dinkster/core'
import { ProductCascadingMenu, ProductIcon, ProductMenu, type ProductMenuItem } from '@dinkster/ui'
import Monitor from 'lucide-solid/icons/monitor'
import Server from 'lucide-solid/icons/server'
import Network from 'lucide-solid/icons/network'
import type { AppState, Backend, Tab } from './app-state.js'
import { useAppMessage } from './locale.js'
import { useSignal } from './solid-adapter.js'
import { workerFor } from './run-machines.js'

export function configuredWorkers(backend: Backend) {
  const state = backend.workerCatalog.get()
  return state.status === 'ready' ? state.workers : []
}

function MachineIcon(props: { worker: string; ready: boolean; mixed?: boolean }) {
  return <span class="run-machine-icon" data-ready={props.ready}>
    <ProductIcon icon={props.mixed ? Network : props.worker === 'local' ? Monitor : Server} />
    <span class="dinkster-connection-dot" aria-hidden="true" />
  </span>
}

export function RunMachineMenu(props: { app: AppState; tab: Tab; canQueue: boolean }) {
  const message = useAppMessage()
  const { app } = props
  const backends = useSignal(app.backendsTick)
  const changes = useSignal(app.machines.changed)
  const compiled = useSignal(app.compilePreviews.comparisonCompilesChanged)
  const backend = createMemo(() => (backends(), app.backendForTab(props.tab)))
  const refresh = () => { if (backend().registry.get()) void app.refreshBackendWorkers(backend()) }
  onMount(() => {
    window.addEventListener('focus', refresh)
    onCleanup(() => window.removeEventListener('focus', refresh))
  })
  const workers = createMemo(() => (backends(), configuredWorkers(backend())))
  const doc = createMemo(() => useSignal(props.tab.store.document))
  const plan = createMemo(() => {
    changes(); workers()
    const current = app.machines.plan(props.tab, backend())
    if (current?.overrides.size) doc()()
    return current
  })
  const name = (worker: string) => worker === 'local'
    ? backend().id === 'local' ? message('machines.local') : backend().label
    : worker
  const ready = (worker: string) => workers().some((w) => w.name === worker && w.status === 'connected')
  const destinations = createMemo(() => {
    const current = plan()
    if (!current) return []
    if (!current.overrides.size) return [current.worker]
    doc()(); compiled()
    const preview = app.compilePreviews.previewComparisonCompile(props.tab)
    if (!preview?.ok) return [...new Set([current.worker, ...Array.from(current.overrides.values(), (item) => item.worker)])]
    const active = new Set<string>()
    for (const key of Object.values(preview.artifact.provenance.toSource)) {
      if (!current.overrides.has(key)) active.add(workerFor(current, parseOccurrenceKey(key)))
    }
    return active.size ? [...active] : [current.worker]
  })
  const label = () => destinations().length > 1
    ? message('machines.mixed', { count: destinations().length }) : name(destinations()[0]!)
  const items = createMemo(() => {
    const current = plan()
    if (!current) return []
    const rows: (ProductMenuItem | 'separator' | { note: string })[] = workers().map(({ name: worker, status }) => ({
      label: name(worker),
      labelContent: <span class="run-machine-row"><MachineIcon worker={worker} ready={status === 'connected'} />{name(worker)}</span>,
      selected: worker === current.worker,
      ...(status !== 'connected' && { disabled: true, disabledReason: message('machines.offline') }),
      onSelect: () => app.machines.choose(props.tab, backend(), worker),
    }))
    if (current.overrides.size) {
      rows.push('separator')
      for (const [key, item] of current.overrides) rows.push({
        label: message('machines.override', { title: item.title, worker: name(item.worker) }),
        description: message('machines.clear'),
        onSelect: () => app.machines.choose(props.tab, backend(), undefined, parseOccurrenceKey(key)),
      })
      rows.push({ label: message('machines.all'), disabled: !props.canQueue || !ready(current.worker), showWhenDisabled: true,
        onSelect: () => app.queue(props.tab, { kind: 'full' }, [], true) })
    }
    return rows
  })
  return <Show when={plan()}>
    <div class="run-machine" data-mixed={destinations().length > 1} onPointerDown={refresh} onKeyDown={event => {
      if (event.key === 'Enter' || event.key === ' ') refresh()
    }}>
      <ProductMenu label={label()} title={label()} triggerTestId="run-machine" menuTestId="run-machines"
        heading={message('machines.default')} align="end" items={items()}
        labelContent={<span class="run-machine-row">
          <MachineIcon worker={destinations()[0]!} mixed={destinations().length > 1} ready={destinations().every(ready)} />
          <span class="run-machine-name">{label()}</span>
        </span>} />
    </div>
  </Show>
}

export interface MachineAnchor { x: number; y: number; tab: Tab; occurrence: Occurrence; backend: Backend }

export function SubgraphMachineMenu(props: { app: AppState; anchor: MachineAnchor; close: () => void }) {
  const message = useAppMessage()
  const { app, anchor } = props
  const { tab, backend, occurrence } = anchor
  const catalog = useSignal(backend.workerCatalog)
  const selected = app.machines.plan(tab, backend)?.overrides.get(occurrenceKey(occurrence))?.worker
  onMount(() => { void app.refreshBackendWorkers(backend) })
  const entries = () => {
    catalog()
    return [...configuredWorkers(backend).map(({ name, status }) => ({ sep: false, item: {
      id: `machine.${name}`, label: name === 'local' ? backend.id === 'local' ? message('machines.local') : backend.label : name,
      icon: name === 'local' ? 'monitor' : 'server', checked: selected === name,
      disabled: status !== 'connected', ...(status !== 'connected' && { hint: message('machines.offline') }),
      action: { kind: 'host' as const, action: name },
    } })), { sep: true, item: { id: 'machine.default', label: message('machines.clear'), checked: !selected,
      action: { kind: 'host' as const, action: '' } } }]
  }
  return <ProductCascadingMenu anchor={anchor} entries={entries()} onClose={props.close} onInvoke={({ action }) => {
    if (action.kind === 'host' && app.backendForTab(tab) === backend)
      app.machines.choose(tab, backend, action.action || undefined, occurrence)
    props.close()
  }} />
}
