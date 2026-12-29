import {
  asNodeId, createSignal, occurrenceKey, parseOccurrenceKey, subgraphDefIdOf,
  type GraphDef, type Json, type NodeData, type Occurrence, type WorkflowDocument,
} from '@dinkster/core'
import { uuidv4 } from '@dinkster/client'
import type { TabLifecycle } from './app-state-piece.js'
import type { AppState, Backend, Tab } from './app-state.js'
import type { RemoteRuns, RunDestinationRow, RunKey } from './desktop-bridge.js'

export type RemoteProject = NonNullable<NonNullable<Parameters<Backend['connection']['submit']>[1]>['remoteProject']> & {
  readonly name: string
  readonly generation: number
  readonly root: string
  readonly preparationInstance?: string
}

/** Names from a document are preferences, never authority to use a machine. */
export function portableWorkflow(doc: WorkflowDocument): WorkflowDocument {
  let graphs: Record<string, GraphDef> | undefined
  for (const [id, graph] of Object.entries(doc.graphs)) {
    let nodes: Record<string, NodeData> | undefined
    for (const [key, node] of Object.entries(graph.nodes)) {
      if (node.executionTarget === undefined && node.region?.executionTarget === undefined) continue
      nodes ??= { ...graph.nodes }
      const { executionTarget: _target, ...clean } = node
      if (node.region) {
        const { executionTarget: _regionTarget, ...region } = node.region
        clean.region = region
      }
      nodes[key] = clean
    }
    if (!nodes && graph.executionTarget === undefined) continue
    graphs ??= { ...doc.graphs }
    const { executionTarget: _target, ...clean } = graph
    graphs[id] = { ...clean, nodes: nodes ?? graph.nodes }
  }
  return graphs ? { ...doc, graphs } : doc
}

export interface MachinePlan {
  readonly worker: string
  readonly overrides: ReadonlyMap<string, { readonly worker: string; readonly title: string; readonly definition: string }>
}

export function workerFor(plan: MachinePlan, occurrence: Occurrence): string {
  const path = occurrence.instancePath
  for (let i = path.length - 1; i >= 0; i--) {
    const key = occurrenceKey({ instancePath: path.slice(0, i), node: path[i]! })
    const choice = plan.overrides.get(key)
    if (choice) return choice.worker
  }
  return plan.worker
}

export function machineOccurrence(target: { instancePath: readonly string[]; nodeId: string }): Occurrence {
  return { instancePath: target.instancePath.map(asNodeId), node: asNodeId(target.nodeId) }
}

const initial: MachinePlan = { worker: 'local', overrides: new Map() }

function subgraph(doc: WorkflowDocument, occurrence: Occurrence) {
  let graph = doc.graphs[doc.root]
  for (const id of occurrence.instancePath) {
    const type = graph?.nodes[id]?.type
    graph = type ? doc.graphs[subgraphDefIdOf(type) ?? ''] : undefined
  }
  const node = graph?.nodes[occurrence.node]
  const definition = node && subgraphDefIdOf(node.type)
  if (!definition || !doc.graphs[definition]) return
  return { definition, title: node?.title || doc.graphs[definition].name || occurrence.node }
}

/** Keep approvals in this window, scoped to one workflow session and coordinator. */
export class RunMachines implements TabLifecycle {
  constructor(private readonly app: Pick<AppState, 'tabs' | 'backendForTab'>) {}

  readonly changed = createSignal(0)
  private readonly plans = new Map<string, Map<Backend, MachinePlan>>()
  readonly unavailable = new Map<string, string>()
  private readonly projects = new Map<string, { backend: Backend; project: RemoteProject }>()
  readonly destinations = createSignal<readonly RunDestinationRow[]>([])
  // A revoked choice must not silently become a local run.
  private readonly signed = new Map<string, RunDestinationRow | null>()
  private readonly signedJobs = new Map<string, { key?: RunKey }>()
  private session?: { bridge: RemoteRuns; clientId: string }

  connect(bridge: RemoteRuns): () => void {
    const refresh = () => {
      // The editor's direct client ID can contain a private backend URL.
      const session = { bridge, clientId: uuidv4() }
      this.session = session
      this.signedJobs.clear()
      for (const id of this.signed.keys()) this.signed.set(id, null)
      this.destinations.set([])
      this.changed.update(value => value + 1)
      void bridge.listDestinations().then(({ items }) => {
        if (session !== this.session) return
        this.destinations.set(items.filter(row => {
          const { saved } = row
          if (saved !== undefined && (!saved || !saved.owner?.trim() || !saved.name?.trim() || !saved.record ||
            !Number.isSafeInteger(saved.revision) || saved.revision < 1)) return false
          return [row.handle, row.id, row.uid, row.name, row.homeLabel, row.installationLabel]
            .every(value => typeof value === 'string' && value.trim() !== '')
        }).map(row => ({ ...row })))
      }).catch(() => {})
    }
    const unsubscribe = bridge.onChanged(refresh)
    refresh()
    return () => {
      this.signed.clear()
      this.signedJobs.clear()
      this.destinations.set([])
      delete this.session
      unsubscribe()
    }
  }

  signedTarget(id: string) { return this.signed.get(id) }

  selectSigned(tab: Tab, row: RunDestinationRow): void {
    if (!this.destinations.get().includes(row)) return
    if (this.signed.get(tab.id) !== row) this.signedJobs.delete(tab.id)
    this.unavailable.delete(tab.id)
    this.signed.set(tab.id, row)
    this.changed.update(value => value + 1)
  }

  direct(id: string): void {
    this.unavailable.delete(id)
    this.signedJobs.delete(id)
    if (this.signed.delete(id)) this.changed.update(value => value + 1)
  }

  signedJob(id: string) { return this.signedJobs.get(id)?.key }

  async signedReceipt(id: string, key: RunKey) {
    if (this.signedJob(id) !== key) return
    const receipt = await this.session?.bridge.lookup(key).catch(() => undefined)
    if (this.signedJob(id) === key && receipt?.clientId === key.clientId && receipt.jobId === key.jobId) return receipt
  }

  async submitSigned(tab: Tab, row: RunDestinationRow, body?: { jobId: string; graph: Json; targets: readonly string[] }) {
    const session = this.session
    if (!session || this.signed.get(tab.id) !== row || (row.saved ? body !== undefined : !body)) return
    const { bridge, clientId } = session
    const { handle, id, uid } = row
    const jobId = body?.jobId ?? uuidv4()
    const key = { handle, id, uid, clientId, jobId }
    let input: Parameters<RemoteRuns['submit']>[0] = key
    if (body) {
      const { graph, targets } = body
      if (!graph || typeof graph !== 'object' || Array.isArray(graph)) return 'refused'
      input = { ...key, graph, targets }
    }
    // Invalidate the previous result immediately, but don't race admission with a menu lookup.
    const job: { key?: RunKey } = {}
    this.signedJobs.set(tab.id, job)
    this.changed.update(value => value + 1)
    const current = () => this.signedJobs.get(tab.id) === job
    const state = (receipt: Awaited<ReturnType<RemoteRuns['lookup']>> | undefined) =>
      receipt?.clientId === clientId && receipt.jobId === jobId ? receipt.state : undefined
    const admitted = state(await bridge.submit(input).catch(() => undefined))
    if (!current()) return
    const result = admitted && admitted !== 'unknown' ? admitted : state(await bridge.lookup(key).catch(() => undefined))
    if (!current()) return
    job.key = key
    this.changed.update(value => value + 1)
    return result ?? 'unknown'
  }

  bind(tab: Tab, backend: Backend, project: RemoteProject): void {
    this.projects.set(tab.id, { backend, project })
    this.changed.set(this.changed.get() + 1)
  }

  project(tab: Tab, backend: Backend): RemoteProject | undefined {
    const entry = this.projects.get(tab.id)
    if (entry?.backend !== backend) return
    const { project } = entry
    const status = backend.supervisor.get()
    if (project.preparationInstance !== undefined &&
        (backend.connection.status.get() !== 'connected' || status?.instance !== project.preparationInstance ||
         String(status.selectionEpoch) !== project.destination.selection ||
         status.open?.installationId !== project.destination.environmentId)) return
    if (status?.state === 'ready' && status.homeId === project.destination.homeId &&
        status.open?.root === project.root &&
        project.generation === backend.connection.principalGeneration.get()) return project
  }

  sessionReleased(id: string, released?: Tab): void {
    const current = this.app.tabs.get().find(tab => tab.id === id)
    const entry = this.projects.get(id)
    // A title-only wrapper replacement still names the validated document session.
    if (released && current?.store === released.store && entry?.project.preparationInstance !== undefined &&
        this.signedTarget(id) === undefined && !this.unavailable.has(id) &&
        this.app.backendForTab(current) === entry.backend && this.project(current, entry.backend) === entry.project) return
    this.direct(id)
    const removed = this.projects.delete(id)
    if (this.plans.delete(id) || removed) this.changed.set(this.changed.get() + 1)
  }

  principalChanged(tab: Tab): void {
    const signed = this.signed.has(tab.id)
    this.sessionReleased(tab.id)
    if (signed) {
      this.signed.set(tab.id, null)
      this.changed.update(value => value + 1)
    }
  }

  selection(tab: Tab, backend: Backend): MachinePlan | undefined {
    return this.plans.get(tab.id)?.get(backend)
  }

  canRun(tab: Tab, backend: Backend, allHere = false): boolean {
    if (this.signed.has(tab.id)) return !!this.signedTarget(tab.id)
    if (this.unavailable.has(tab.id)) return false
    const plan = this.plan(tab, backend)
    if (!plan) return true
    const catalog = backend.workerCatalog.get()
    const ready = (name: string) => {
      if (name === 'auto') return true
      const worker = catalog.status === 'ready' && catalog.workers.find(row => row.name === name)
      // A preparation-bound project can run locally without permission to enumerate workers.
      return worker ? worker.status === 'connected' : name === 'local'
    }
    return ready(plan.worker) && (allHere || [...plan.overrides.values()].every(choice => ready(choice.worker)))
  }

  plan(tab: Tab, backend: Backend): MachinePlan | undefined {
    if (this.signed.has(tab.id)) return
    const plan = this.selection(tab, backend)
    if (plan) {
      if (!plan.overrides.size) return plan
      const overrides = new Map(plan.overrides)
      for (const [key, choice] of overrides) {
        const current = subgraph(tab.store.doc, parseOccurrenceKey(key))
        if (current?.definition !== choice.definition) overrides.delete(key)
        else if (current.title !== choice.title) overrides.set(key, { ...choice, ...current })
      }
      return { ...plan, overrides }
    }
    const catalog = backend.workerCatalog.get()
    return catalog.status === 'ready' && catalog.workers.length > 1 ? initial : undefined
  }

  choose(tab: Tab, backend: Backend, worker: string | undefined, occurrence?: Occurrence): void {
    if (!occurrence) this.direct(tab.id)
    const plan = this.plan(tab, backend) ?? initial
    const overrides = new Map(plan.overrides)
    if (occurrence) {
      const key = occurrenceKey(occurrence)
      if (worker === undefined) overrides.delete(key)
      else {
        const target = subgraph(tab.store.doc, occurrence)
        if (!target) return
        overrides.set(key, { worker, ...target })
      }
    }
    const plans = this.plans.get(tab.id) ?? new Map<Backend, MachinePlan>()
    plans.set(backend, { worker: occurrence ? plan.worker : worker!, overrides })
    this.plans.set(tab.id, plans)
    this.changed.set(this.changed.get() + 1)
  }
}
