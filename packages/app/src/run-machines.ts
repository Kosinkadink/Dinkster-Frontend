import {
  asNodeId, createSignal, occurrenceKey, parseOccurrenceKey, subgraphDefIdOf,
  type GraphDef, type NodeData, type Occurrence, type WorkflowDocument,
} from '@dinkster/core'
import type { TabLifecycle } from './app-state-piece.js'
import type { Backend, Tab } from './app-state.js'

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
  readonly changed = createSignal(0)
  private readonly plans = new Map<string, { backend: Backend; plan: MachinePlan }>()

  sessionReleased(id: string): void {
    if (this.plans.delete(id)) this.changed.set(this.changed.get() + 1)
  }

  principalChanged(tab: Tab): void { this.sessionReleased(tab.id) }

  plan(tab: Tab, backend: Backend): MachinePlan | undefined {
    const entry = this.plans.get(tab.id)
    if (entry?.backend === backend) {
      if (!entry.plan.overrides.size) return entry.plan
      const overrides = new Map(entry.plan.overrides)
      for (const [key, choice] of overrides) {
        const current = subgraph(tab.store.doc, parseOccurrenceKey(key))
        if (current?.definition !== choice.definition) overrides.delete(key)
        else if (current.title !== choice.title) overrides.set(key, { ...choice, ...current })
      }
      return { ...entry.plan, overrides }
    }
    const catalog = backend.workerCatalog.get()
    return catalog.status === 'ready' && catalog.workers.length > 1 ? initial : undefined
  }

  choose(tab: Tab, backend: Backend, worker: string | undefined, occurrence?: Occurrence): void {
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
    this.plans.set(tab.id, { backend, plan: { worker: occurrence ? plan.worker : worker!, overrides } })
    this.changed.set(this.changed.get() + 1)
  }
}
