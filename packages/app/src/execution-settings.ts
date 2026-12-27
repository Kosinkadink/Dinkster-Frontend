import {
  createSignal, executionRoles, executionSettingKey, occurrenceKey, subgraphDefIdOf,
  type CompileInput, type NodeId, type NodeSchema, type WorkflowDocument,
} from '@dinkster/core'
import type { TabLifecycle } from './app-state-piece.js'
import type { Backend, Tab } from './app-state.js'

export type ExecutionBypass = CompileInput['executionBypass']

/** A local choice belongs to the open tab, never to its saved or shared document. */
export class ExecutionSettings implements TabLifecycle {
  readonly changed = createSignal(0)
  private readonly choices = new Map<string, { backend: Backend; bypass: ExecutionBypass }>()

  get(tab: Tab, backend: Backend): ExecutionBypass {
    const choice = this.choices.get(tab.id)
    return choice?.backend === backend ? choice.bypass : undefined
  }

  set(tab: Tab, backend: Backend, bypass: ExecutionBypass): void {
    if (bypass === undefined) this.sessionReleased(tab.id)
    else {
      this.choices.set(tab.id, { backend, bypass })
      this.changed.update(n => n + 1)
    }
  }

  sessionReleased(id: string): void {
    if (this.choices.delete(id)) this.changed.update(n => n + 1)
  }

  principalChanged(tab: Tab): void { this.sessionReleased(tab.id) }
}

export interface ExecutionSettingsInput {
  readonly document: WorkflowDocument
  readonly schemas: ReadonlyMap<string, NodeSchema>
}

export function executionRows({ document, schemas }: ExecutionSettingsInput) {
  const rows: { key: string; role: string; title: string; path: string }[] = []
  const ancestors = new Set<string>()
  function visit(id: string, instancePath: readonly NodeId[]) {
    const graph = document.graphs[id]
    if (!graph || ancestors.has(id)) return
    ancestors.add(id)
    for (const node of Object.values(graph.nodes)) {
      if (node.virtual || (node.mode ?? 'active') !== 'active') continue
      const child = subgraphDefIdOf(node.type)
      if (child !== undefined) { visit(child, [...instancePath, node.id]); continue }
      const schema = schemas.get(node.type)
      const role = executionRoles.find(role => role === schema?.editorRole)
      if (!schema || !role) continue
      const path = occurrenceKey({ instancePath, node: node.id })
      rows.push({ key: executionSettingKey(path, schema), role, title: node.title || schema.displayName, path })
    }
    ancestors.delete(id)
  }
  visit(document.root, [])
  return rows
}
