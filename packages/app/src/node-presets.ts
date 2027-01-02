import { boundaryItems, buildGraphConnectivity, planPresetInsertion, type CommandInvocation, type JsonObject, type NodeSchema, type ResolvedMenuGroup } from '@dinkster/core'
import { isReadOnlyTab, type AppState, type Tab } from './app-state.js'

/** A compact shortcut opens the same node with its large editor folded. */
export function compactPresetEditor(schema: NodeSchema | undefined, from: string | undefined) {
  if (!from) return undefined
  for (const row of schema?.body ?? []) {
    if (row.kind === 'editor' && row.widget.options['compactPreset'] === from) {
      const sections = row.widget.options['compactPresetOpenSections']
      return { id: row.id, open: Array.isArray(sections) ? sections.filter((id): id is string => typeof id === 'string' && id.length > 0) : [] }
    }
  }
}

export function presetMenu(schema: NodeSchema | undefined, nodeId: string, label: string): ResolvedMenuGroup[] {
  if (!schema?.presets?.length) return []
  return [{ group: '00-presets', items: [{ id: 'core.node.presets', label,
    children: schema.presets.map(({ name, from }) => ({
      id: `core.node.preset.${from}`, label: name,
      action: { kind: 'host', action: 'applyNodePreset', params: { nodeId, from } },
    })),
  }] }]
}

export async function applyNodePreset(app: AppState, tab: Tab, graphId: string, nodeId: string, from: string) {
  const registry = app.registryForTab(tab)
  const doc = tab.store.doc
  const graph = doc.graphs[graphId]
  const node = graph?.nodes[nodeId]
  if (!node || !graph || !registry || isReadOnlyTab(tab)) return
  const type = node.modelProfile?.source ?? node.type
  const stack = tab.graphStack.get()
  const rule = await app.presetRuleForTab(tab, type, from)
  if (!rule || app.activeTab() !== tab || tab.store.doc !== doc || tab.graphStack.get() !== stack ||
    app.registryForTab(tab) !== registry || isReadOnlyTab(tab)) return
  const { plan } = planPresetInsertion(doc, graphId, nodeId, rule, registry.resolve)
  if (!plan || plan.to !== type) return
  const connected = buildGraphConnectivity(graph)(node.id)
  const promoted = node.type.startsWith('#') ? boundaryItems(doc.graphs[node.type.slice(1)]?.boundary, 'inputs') : undefined
  const values: Record<string, JsonObject[string]> = {}
  const mapping = rule.cases[plan.caseIndex]!
  for (const key of Object.keys(mapping.inputs ?? {})) {
    if (connected.isInputConnected(key) || connected.isInputBound?.(key)) continue
    if (promoted && !promoted.some(item => item.promoted && item.id === key)) continue
    if (Object.hasOwn(plan.values, key)) values[key] = plan.values[key]!
  }
  const invocations: CommandInvocation[] = []
  for (const [construct, option] of Object.entries(mapping.slotVariants ?? {})) {
    if (!promoted) invocations.push({
      command: 'dynamic.selectOption', params: { graphId, nodeId, construct, option },
    })
  }
  invocations.push({ command: 'node.setValues', params: { graphId, nodeId, values, preset: true } })
  await app.dispatchTo(tab, { command: 'batch', params: { invocations } as unknown as JsonObject })
}
