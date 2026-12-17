import { vi } from 'vitest'
import { DinksterConnection } from '@dinkster/client'
import { schemaForHostRole, type NodeSchema, type WorkflowDocument } from '@dinkster/core'
import { AppState } from '../../src/app-state.js'
import { scopedStorageKey } from '../../src/projects.js'
import { CommandRegistry, KeybindingRegistry, SettingsRegistry } from '../../src/settings.js'

export function shortcutApp(run = () => {}) {
  const commands = new CommandRegistry()
  commands.register({ id: 'workflow.queue', label: 'Queue', run })
  const keybindings = new KeybindingRegistry(new SettingsRegistry(workflowStorage()), commands)
  keybindings.register({ command: 'workflow.queue', combo: 'Ctrl+Enter', additionalCombos: ['Meta+Enter'] })
  return { commands, keybindings }
}

function workflowStorage(restored?: WorkflowDocument): Storage {
  const values = new Map<string, string>()
  if (restored !== undefined) values.set(scopedStorageKey('dinkster.openTabs'), JSON.stringify({
    v: 1, active: restored.lineage, tabs: [{ title: 'Restored workflow', doc: restored }],
  }))
  return {
    get length() { return values.size },
    clear: () => values.clear(),
    getItem: (key: string) => values.get(key) ?? null,
    key: (index: number) => [...values.keys()][index] ?? null,
    removeItem: (key: string) => { values.delete(key) },
    setItem: (key: string, value: string) => { values.set(key, value) },
  }
}

export function createWorkflowApp(schemas: readonly NodeSchema[] | null = [], restored?: WorkflowDocument): AppState {
  if (!vi.isMockFunction(DinksterConnection.prototype.listLibrary))
    vi.spyOn(DinksterConnection.prototype, 'listLibrary').mockResolvedValue({ records: [] })
  vi.stubGlobal('localStorage', workflowStorage(restored))
  const app = new AppState()
  // Null preserves catalog absence for tests of schema-arrival ordering.
  if (schemas !== null) {
    const byType = new Map(schemas.map((schema) => [schema.type, schema]))
    app.registry.set({ connection: app.connection.id, schemas: byType, diagnostics: [],
      hash: 'workflow-test', resolve: Object.assign((type: string) => byType.get(type),
        { forHostRole: (name: string) => schemaForHostRole(byType.values(), name) }) })
  }
  return app
}

export function prepareWorkflowApp(app: AppState): AppState {
  if (!vi.isMockFunction(DinksterConnection.prototype.listLibrary))
    vi.spyOn(DinksterConnection.prototype, 'listLibrary').mockResolvedValue({ records: [] })
  if (globalThis.localStorage === undefined) vi.stubGlobal('localStorage', workflowStorage())
  for (const backend of app.backends.get()) {
    if (backend.registry.get() === undefined) {
      backend.registry.set({ connection: backend.id, schemas: new Map(), diagnostics: [],
        hash: 'workflow-test', resolve: () => undefined })
    }
  }
  return app
}
