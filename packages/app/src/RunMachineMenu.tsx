import { Show, createEffect, createMemo, createSignal, onCleanup, onMount } from 'solid-js'
import { occurrenceKey, parseOccurrenceKey, type Occurrence } from '@dinkster/core'
import { ProductCascadingMenu, ProductIcon, ProductMenu, type ProductMenuItem } from '@dinkster/ui'
import Monitor from 'lucide-solid/icons/monitor'
import Server from 'lucide-solid/icons/server'
import Network from 'lucide-solid/icons/network'
import type { AppState, Backend, Tab } from './app-state.js'
import type { RunDestinationRow, RunKey } from './desktop-bridge.js'
import { useAppMessage } from './locale.js'
import { useSignal } from './solid-adapter.js'
import { workerFor, type RemoteProject } from './run-machines.js'
import { engineProjectsRead } from './engine-reads.js'
import { ProductSelect } from './ProductSelect.js'

async function runProjects(backend: Backend): Promise<readonly RemoteProject[]> {
  const { connection } = backend
  const root = backend.supervisor.get()?.open?.root
  const generation = connection.principalGeneration.get()
  const destination = (await connection.activeEnvironment())?.runDestination
  if (!destination) return []
  const projects = await engineProjectsRead(connection)()
  const status = backend.supervisor.get()
  if (!root || status?.homeId !== destination.homeId || status.open?.root !== root ||
      generation !== connection.principalGeneration.get()) return []
  return projects.flatMap(({ name, id, uid, deleted }) => uid && !deleted ? [{ name, id, uid, destination, generation, root }] : [])
}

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
  const authorized = useSignal(app.machines.destinations)
  const signed = () => (changes(), app.machines.signedTarget(props.tab.id))
  const [open, setOpen] = createSignal(false)
  const job = createMemo(() => open() ? (changes(), app.machines.signedJob(props.tab.id)) : undefined)
  const [detail, setDetail] = createSignal<{ key: RunKey; lines: string[] }>()
  const compiled = useSignal(app.compilePreviews.comparisonCompilesChanged)
  const backend = createMemo(() => (backends(), app.backendForTab(props.tab)))
  const connections = useSignal(app.backends)
  const homes = createMemo(() => (backends(), connections().filter(b => b.id !== 'local' && b.supervisor.get()?.role === 'home')))
  const [projects, setProjects] = createSignal(new Map<Backend, readonly RemoteProject[] | null>())
  let request = 0
  const refresh = () => { if (backend().registry.get()) void app.refreshBackendWorkers(backend()) }
  createEffect(() => {
    const key = job()
    setDetail(undefined)
    if (!key) return
    const id = props.tab.id
    let active = true
    let timer: number | undefined
    const check = async () => {
      const receipt = await app.machines.signedReceipt(id, key)
      if (!active || key !== job()) return
      const state = receipt?.state
      const lines = [state === 'completed' || state === 'queued' || state === 'running'
        ? message('machines.receipt', { state: message(`execution.status.${state}`) })
        : message('machines.resultUnavailable')]
      if (state === 'completed' && receipt?.outputs) {
        for (const [target, ports] of Object.entries(receipt.outputs)) {
          for (const [port, value] of Object.entries(ports)) {
            lines.push(message('machines.output', { target, port, value: String(value) }))
          }
        }
      }
      setDetail({ key, lines })
      if (state === 'queued' || state === 'running') timer = window.setTimeout(check, 1000)
    }
    void check()
    onCleanup(() => {
      active = false
      clearTimeout(timer)
    })
  })
  const discover = () => {
    setOpen(true)
    refresh()
    const current = ++request
    setProjects(new Map())
    for (const home of homes()) {
      if (home.supervisor.get()?.state !== 'ready') continue
      void runProjects(home).catch(() => null).then(rows => {
        if (current === request) setProjects(previous => new Map(previous).set(home, rows))
      })
    }
  }
  onMount(() => {
    window.addEventListener('focus', refresh)
    onCleanup(() => window.removeEventListener('focus', refresh))
  })
  const workers = createMemo(() => (backends(), configuredWorkers(backend())))
  const doc = createMemo(() => useSignal(props.tab.store.document))
  const plan = createMemo(() => {
    changes(); workers()
    const current = app.machines.plan(props.tab, backend()) ?? (homes().length || authorized().length || signed() !== undefined || app.machines.unavailable.has(props.tab.id) ? { worker: 'local', overrides: new Map() } : undefined)
    if (current?.overrides.size) doc()()
    return current
  })
  const name = (worker: string) => worker === 'auto' ? message('machines.auto') : worker === 'local'
    ? backend().id === 'local' ? message('machines.local') : backend().label
    : worker
  const preparationReady = () => {
    backends(); changes()
    const current = backend()
    const project = app.machines.project(props.tab, current)
    const status = current.supervisor.get()
    return props.canQueue && !app.machines.unavailable.has(props.tab.id) &&
      current.workerCatalog.get().status === 'error' && current.connection.status.get() === 'connected' &&
      project?.preparationInstance !== undefined && status?.instance === project.preparationInstance &&
      String(status.selectionEpoch) === project.destination.selection &&
      status.open?.installationId === project.destination.environmentId
  }
  const ready = (worker: string) => worker === 'auto' || workers().some((w) => w.name === worker && w.status === 'connected') ||
    (worker === 'local' && preparationReady()) ||
    (authorized().length > 0 && worker === 'local' && backend().workerCatalog.get().status === 'unsupported' && backend().connection.status.get() === 'connected')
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
  const label = () => {
    backends(); changes()
    const row = signed()
    if (row === null) return message('machines.unavailable', { worker: message('machines.default') })
    if (row?.saved) return message('machines.sharedName', { name: row.saved.name })
    if (row) return message('machines.signedDestination', { home: row.homeLabel, installation: row.installationLabel, project: row.name })
    const missing = app.machines.unavailable.get(props.tab.id) ?? destinations().find(worker => worker !== 'local' && !ready(worker))
    if (missing) return message('machines.unavailable', { worker: missing })
    const worker = destinations().length > 1 ? message('machines.mixed', { count: destinations().length }) : name(destinations()[0] ?? 'local')
    const project = app.machines.project(props.tab, backend())
    const repeated = project?.preparationInstance !== undefined && destinations().length === 1 &&
      destinations()[0] === 'local' && worker === project.name
    const target = project && !repeated ? message('machines.destination', { worker, project: project.name }) : worker
    return (backend().id !== 'local' && !project) || !destinations().every(ready) ? message('machines.unavailable', { worker: target }) : target
  }
  const items = createMemo(() => {
    const current = plan()
    if (!current) return []
    const rows: (ProductMenuItem | 'separator' | { note: string })[] = workers().map(({ name: worker, status }) => ({
      label: name(worker),
      labelContent: <span class="run-machine-row"><MachineIcon worker={worker} ready={status === 'connected'} />{name(worker)}</span>,
      selected: signed() === undefined && worker === current.worker,
      ...(status !== 'connected' && { disabled: true, disabledReason: message('machines.offline') }),
      onSelect: () => app.machines.choose(props.tab, backend(), worker),
    }))
    if (rows.length > 1) rows.push({ label: name('auto'), selected: current.worker === 'auto',
      onSelect: () => app.machines.choose(props.tab, backend(), 'auto') })
    if (!rows.length && backend().id === 'local') rows.push({ label: name('local'),
      onSelect: () => app.setTabTarget(props.tab.id, backend().id) })
    if (current.overrides.size) {
      rows.push('separator')
      for (const [key, item] of current.overrides) rows.push({
        label: message('machines.override', { title: item.title, worker: name(item.worker) }),
        description: message('machines.clear'),
        onSelect: () => app.machines.choose(props.tab, backend(), undefined, parseOccurrenceKey(key)),
      })
      rows.push({ label: message('machines.all', { worker: name(current.worker) }), disabled: !props.canQueue || !ready(current.worker), showWhenDisabled: true,
        onSelect: () => app.queue(props.tab, { kind: 'full' }, [], true) })
    }
    for (const other of connections()) {
      if (!homes().includes(other)) {
        if (other !== backend()) rows.push({ label: other.label, onSelect: () => app.setTabTarget(props.tab.id, other.id) })
        continue
      }
      const list = projects().get(other)
      const open = other.supervisor.get()?.open
      rows.push({ note: message('machines.outputs', { home: other.label, installation: open?.name ?? open?.root.split(/[\\/]/).pop() ?? other.baseUrl }) })
      if (!list?.length) {
        rows.push({ note: other.supervisor.get()?.state !== 'ready' || list === null ? message('machines.offline') :
          list === undefined ? message('projects.loading') : message('machines.unsupported') })
      }
      for (const project of list ?? []) rows.push({
        label: message('machines.project', { name: project.name, id: project.id }),
        selected: signed() === undefined && other === backend() && app.machines.project(props.tab, other)?.uid === project.uid,
        onSelect: () => {
          app.machines.bind(props.tab, other, project)
          app.setTabTarget(props.tab.id, other.id)
        },
      })
    }
    const addDestination = (row: RunDestinationRow) => {
      const { saved, homeLabel: home, installationLabel: installation } = row
      if (!saved) rows.push({ note: message('machines.outputs', { home, installation }) })
      rows.push({
        label: saved ? saved.name : message('machines.project', { name: row.name, id: row.id }),
        ...(saved && { description: message('machines.sharedOwner', { owner: saved.owner, revision: saved.revision, home, installation }) }),
        selected: signed() === row,
        onSelect: () => app.machines.selectSigned(props.tab, row),
      })
      if (signed() === row && job()) {
        const result = detail()
        const lines = result && result.key === job() ? result.lines : [message('machines.checkingResult')]
        for (const note of lines) rows.push({ note })
      }
    }
    for (const row of authorized()) if (!row.saved) addDestination(row)
    const shared = authorized().filter(row => row.saved)
    if (shared.length) rows.push('separator', { note: message('machines.shared') })
    for (const row of shared) addDestination(row)
    return rows
  })
  return <Show when={plan()} fallback={<Show when={connections().length > 1}>
    <ProductSelect context="tab-target" testId="tab-target" ariaLabel={message('shell.workflow.queueBackend')}
      dataAttributes={{ 'data-tooltip-label': message('shell.workflow.queueBackend') }}
      selectedId={backend().id} options={connections().map(b => ({ id: b.id, label: b.label, value: b.id }))}
      onSelect={option => app.setTabTarget(props.tab.id, option.value)} />
  </Show>}>
    <div class="run-machine">
      <ProductMenu label={label()} title={label()} triggerTestId="run-machine" menuTestId="run-machines"
        heading={message('machines.default')} align="end" items={items()} onOpen={discover} onClose={() => setOpen(false)}
        labelContent={<span class="run-machine-row">
          <MachineIcon worker={signed() !== undefined ? 'remote' : destinations()[0]!} mixed={destinations().length > 1}
            ready={signed() === undefined ? destinations().every(ready) : !!signed()} />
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
