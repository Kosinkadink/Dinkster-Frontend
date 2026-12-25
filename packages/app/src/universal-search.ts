import { createNodeSearch, decodeSearchHostAction, nodeSearchFields, scoreMatch, searchVisibilityOf, sha256Hex, t, type NodeSchema, type PackInfo, type SearchAction, type SearchProvider, type SearchResult } from '@dinkster/core'
import { LIBRARY_SCOPE, WORKFLOW_LABEL, type AppState } from './app-state.js'
import { RemoteNodeCatalog, type CatalogNode } from './node-catalog.js'
import { activeProjectId } from './projects.js'
import { blueprintLabels, placementKey } from './blueprint-search.js'
import { palettePreviewSchema, placementSchemaKey } from './palette-node-preview.js'
import type { SettingsRegistry } from './settings.js'
import { buildSettingsSearchIndex, querySettingsIndex, searchableSettingsDefinitions, settingsCategoryLabel } from './settings-search.js'
import { createRoot } from 'solid-js'
import { createPageLoad, retainedPageValue } from '@dinkster/ui'
import { dataRead } from './data-invalidation.js'

export const SEARCH_RECENTS_SETTING = 'search.recentActivations'
const fields = (title: string, detail = '', keywords: readonly string[] = []) => [
  { text: title, weight: 3 }, { text: detail, weight: 1 }, ...keywords.map((text) => ({ text, weight: 1 })),
]
const catalogKeys = new WeakMap<NodeSchema, { readonly pack: string; readonly key: string }>()
export const catalogNodeKey = (entry: CatalogNode): string => {
  const pack = JSON.stringify([entry.pack.name, entry.pack.version, entry.pack.digest])
  const cached = catalogKeys.get(entry.schema)
  if (cached?.pack === pack) return cached.key
  const key = sha256Hex(JSON.stringify([
    entry.pack.name, entry.pack.version, entry.pack.digest, placementSchemaKey(entry.schema),
  ]))
  catalogKeys.set(entry.schema, { pack, key })
  return key
}
const result = (q: string, id: string, title: string, detail: string | undefined, action: SearchAction, keywords: readonly string[] = []): SearchResult | undefined => {
  const score = scoreMatch(q, fields(title, detail, keywords))
  return score === undefined ? undefined : { id, title, ...(detail !== undefined ? { detail } : {}), score, action, keywords }
}

/** A category path as the search shows where a thing lives: "dev/image" reads "dev / image". */
export function searchPlace(category: string): string {
  return category.split('/').map((part) => part.trim()).filter(Boolean).join(' / ')
}

/** Secondary context for node rows; canonical identity is added only when a display name collides. */
export function nodeSearchDetail(
  schema: Pick<NodeSchema, 'type' | 'displayName' | 'category' | 'pack'>,
  duplicateNames: ReadonlySet<string>,
  packs?: ReadonlyMap<string, Pick<PackInfo, 'displayName'>>,
): string {
  if (!duplicateNames.has(schema.displayName)) return schema.category
  const pack = schema.pack === undefined ? undefined : packs?.get(schema.pack)?.displayName ?? schema.pack
  return [...(pack === undefined ? [] : [pack]), schema.category, schema.type].join(' - ')
}

export function searchRecents(settings: SettingsRegistry): readonly string[] {
  try { const value = JSON.parse(settings.get<string>(SEARCH_RECENTS_SETTING)); return Array.isArray(value) ? value.filter((x): x is string => typeof x === 'string').slice(0, 20) : [] } catch { return [] }
}
export function recordSearchRecent(settings: SettingsRegistry, key: string): void {
  settings.set(SEARCH_RECENTS_SETTING, JSON.stringify([key, ...searchRecents(settings).filter((id) => id !== key)].slice(0, 20)))
}

export function registerCoreSearchProviders(app: AppState): readonly (() => void)[] {
  let indexedSchemas: readonly NodeSchema[] = []
  let indexedPacks: ReadonlyMap<string, PackInfo> | undefined
  let nodeSearch = createNodeSearch<NodeSchema>([], nodeSearchFields, (schema) => schema.displayName)
  const workflowRead = (q: string) => {
    const backend = app.libraryBackend()
    if (backend === undefined || q.trim() === '') return undefined
    const project = activeProjectId()
    return dataRead(backend.connection, 'workflow-search', [backend.id, project, backend.connection.principalGeneration.get(), q], async (): Promise<readonly SearchResult[]> => {
      const page = await backend.connection.listLibrary({ scope: LIBRARY_SCOPE, project, query: q, label: WORKFLOW_LABEL, limit: 20 })
      // The engine ranks the query; keep its order.
      return page.records.map((record, index) => ({
        id: record.id, title: record.name,
        ...(record.folder === undefined ? {} : { detail: record.folder }),
        score: page.records.length - index,
        action: { kind: 'host' as const, action: 'workflow.open' as const, params: { id: record.id, backendId: backend.id } },
      }))
    }, { live: false })
  }
  const providers: SearchProvider[] = [
    // Search offers only what it can run now; the row appears once its command can run.
    { id: 'core.commands', get label() { return t('search.providers.commands') }, prefix: '>', priority: 40, query: (q) => app.commands.list().flatMap((command) => {
      if (command.enabled?.() === false) return []
      const match = result(q, command.id, command.label, app.keybindings.combo(command.id), { kind: 'host', action: 'command.run', params: { id: command.id } })
      return match ? [match] : []
    }) },
    { id: 'core.settings', get label() { return t('search.providers.settings') }, prefix: '#', priority: 30, query: (q) => querySettingsIndex(buildSettingsSearchIndex(searchableSettingsDefinitions(app.settings.list()), (d) => app.settings.categoryOf(d), app.commands.list()), q).flatMap((group) => group.matches.map((match) => ({
      id: match.id, title: match.name, detail: settingsCategoryLabel(group.category, (key) => t(key)), score: match.score,
      action: { kind: 'host' as const, action: 'settings.open', params: { category: match.action.category, id: match.action.id } },
    }))) },
    { id: 'core.nodes', get label() { return t('search.providers.nodes') }, prefix: '@', priority: 60, query: (q) => {
      const tab = app.activeTab()
      const registry = tab && tab.execution === undefined && app.canvasBridge.get() ? app.registryForTab(tab) ?? app.keptRegistryForTab(tab) : undefined
      const external = tab === undefined || tab.execution !== undefined || !app.canvasBridge.get() ? [] : app.searchCatalog.get().filter((entry) =>
        !registry?.schemas.has(entry.schema.type) && !registry?.packs?.has(entry.pack.name))
      const externalByType = new Map(external.map((entry) => [entry.schema.type, entry]))
      const schemas = [...(registry?.schemas.values() ?? []), ...[...externalByType.values()].map((entry) => entry.schema)].filter((schema) => searchVisibilityOf(schema) === 'normal')
      const duplicateNames = duplicateNodeNames(schemas)
      const backendId = tab === undefined ? '' : app.backendForTab(tab).id
      if (indexedPacks !== registry?.packs || schemas.length !== indexedSchemas.length ||
        schemas.some((schema, index) => schema !== indexedSchemas[index])) {
        indexedSchemas = schemas
        indexedPacks = registry?.packs
        nodeSearch = createNodeSearch(schemas, (schema) => {
          const pack = externalByType.get(schema.type)?.pack.displayName ??
            (schema.pack === undefined ? undefined : registry?.packs?.get(schema.pack)?.displayName ?? schema.pack)
          return [...nodeSearchFields(schema), ...(pack === undefined ? [] : [{ text: pack, weight: 1 }])]
        }, (schema) => schema.displayName)
      }
      const matches = nodeSearch(q)
      const presets = (tab === undefined || tab.execution !== undefined ? [] : app.canvasBridge.get()?.presetEntries?.() ?? []).flatMap((entry): SearchResult[] => {
        if (entry.schema === undefined) return []
        const score = scoreMatch(q, entry.fields)
        if (score === undefined) return []
        return [{
          id: entry.type, title: entry.name, detail: searchPlace(entry.category), score,
          preview: { version: 1, title: entry.name, fields: [{ label: 'Where', value: searchPlace(entry.category) }] },
          action: { kind: 'host', action: 'node.armPlacement', params: {
            type: entry.type, schemaKey: placementSchemaKey(entry.schema), backendId,
          } },
        }]
      })
      return [...matches.map((schema, index) => {
        const entry = externalByType.get(schema.type)
        return {
        id: schema.type, title: schema.displayName, detail: entry === undefined ? searchPlace(nodeSearchDetail(schema, duplicateNames, registry?.packs))
          : t('search.notInstalled'),
        score: q.trim() === '' ? 0 : matches.length - index,
        preview: { version: 1 as const, title: schema.displayName, ...(schema.description === undefined ? {} : { description: schema.description }), fields: [{
          label: 'Where',
          value: [searchPlace(schema.category), entry?.pack.displayName ?? (schema.pack === undefined ? undefined : registry?.packs?.get(schema.pack)?.displayName ?? schema.pack)].filter((part) => part !== undefined && part !== '').join(' - '),
        }].filter((field) => field.value !== '') },
        action: { kind: 'host' as const, action: entry === undefined ? 'node.armPlacement' as const : 'node.previewInstall' as const, params: {
          type: schema.type,
          schemaKey: entry === undefined ? placementSchemaKey(schema) : catalogNodeKey(entry),
          backendId,
        } },
      }}), ...presets]
    } },
    { id: 'core.blueprints', get label() { return t('search.providers.blueprints') }, priority: 55, query: (q) => {
      const tab = app.activeTab()
      const bridge = tab && tab.execution === undefined ? app.canvasBridge.get() : undefined
      if (tab === undefined || bridge?.blueprintEntries === undefined) return []
      const backendId = app.backendForTab(tab).id
      const entries = bridge.blueprintEntries()
      const labels = blueprintLabels(entries)
      return entries.flatMap((entry) => {
        const label = labels.get(entry.type) ?? entry.category
        const match = result(q, entry.type, entry.name, label, {
          kind: 'host', action: 'blueprint.armPlacement', params: { type: placementKey(entry), backendId },
        }, entry.fields.map((field) => field.text))
        return match === undefined ? [] : [{ ...match,
          ...(entry.placementLabel === undefined ? {} : { placementLabel: entry.placementLabel }),
          preview: {
            version: 1 as const,
            title: entry.name,
            ...(entry.description === undefined ? {} : { description: entry.description }),
            fields: [{ label: 'Where', value: label }],
          },
        }]
      })
    } },
    { id: 'core.workflows', get label() { return t('search.providers.workflows') }, priority: 20, async: true,
      cached: (q) => { const read = workflowRead(q); return read === undefined ? undefined : retainedPageValue(read) },
      query: (q, context) => {
        const read = workflowRead(q)
        if (read === undefined || context.signal.aborted) return []
        return createRoot((dispose) => {
          const page = createPageLoad<readonly SearchResult[]>()
          context.signal.addEventListener('abort', dispose, { once: true })
          return page.load(read, { loading: false }).then(() => {
            if (page.error()) throw page.error()
            return page.value() ?? []
          }).finally(() => { context.signal.removeEventListener('abort', dispose); dispose() })
        })
      },
    },
    { id: 'core.tabs', get label() { return t('search.providers.tabs') }, prefix: '~', priority: 10, query: (q) => app.tabs.get().flatMap((tab) => {
      const match = result(q, tab.id, tab.title, app.isTabDirty(tab.id) ? t('search.edited') : undefined, { kind: 'host', action: 'tab.activate', params: { id: tab.id } })
      return match ? [match] : []
    }) },
  ]
  const disposers = providers.map((provider) => app.searchRegistry.register(provider))
  const nodesAt = providers.findIndex((provider) => provider.id === 'core.nodes')
  const nodesProvider = providers[nodesAt]!
  let unregisterNodes = disposers[nodesAt]!
  disposers[nodesAt] = () => unregisterNodes()
  disposers.push(app.searchCatalog.subscribe(() => {
    indexedSchemas = []
    const finish = app.searchRegistry.beginBatch()
    unregisterNodes()
    unregisterNodes = app.searchRegistry.register(nodesProvider)
    finish(true)
  }))
  return disposers
}

/** Fetch outside query dispatch, so unavailable mirrors never delay installed search. */
export function bindSearchCatalog(app: AppState): () => void {
  let catalog: RemoteNodeCatalog | undefined
  let disposed = false
  const refresh = (revalidate = false) => {
    const baseUrl = app.settings.get<string>('search.registryUrl').trim().replace(/\/+$/, '')
    if (catalog?.baseUrl === baseUrl && !revalidate) return
    if (catalog?.baseUrl !== baseUrl) {
      catalog = new RemoteNodeCatalog(baseUrl)
      app.searchCatalog.set(catalog.cached())
    }
    const current = catalog!
    if (!app.searchOpen.get() && !revalidate) return
    void current.refresh().then((nodes) => {
      if (!disposed && catalog === current) app.searchCatalog.set(nodes)
    })
  }
  refresh()
  const stop = app.settings.changed.subscribe(() => refresh())
  const stopOpen = app.searchOpen.subscribe((open) => { if (open) refresh(true) })
  const stopRequest = app.searchCatalogRequests.subscribe(() => refresh(true))
  return () => { disposed = true; stop(); stopOpen(); stopRequest() }
}

export function searchNodeSchema(app: AppState, action: SearchAction): NodeSchema | undefined {
  const decoded = decodeSearchHostAction(action)
  if (decoded === undefined || (decoded.action !== 'node.armPlacement' && decoded.action !== 'node.previewInstall' && decoded.action !== 'blueprint.armPlacement')) return undefined
  const tab = app.activeTab()
  if (tab === undefined || tab.execution !== undefined || app.backendForTab(tab).id !== decoded.params.backendId) return undefined
  if (decoded.action === 'blueprint.armPlacement') {
    const entry = app.canvasBridge.get()?.blueprintEntries?.().find((item) => placementKey(item) === decoded.params.type)
    if (entry === undefined) return undefined
    return palettePreviewSchema(entry)
  }
  const preset = app.canvasBridge.get()?.presetEntries?.().find((entry) => entry.type === decoded.params.type)
  const installed = preset?.schema ?? (app.registryForTab(tab) ?? app.keptRegistryForTab(tab))?.resolve(decoded.params.type)
  if (decoded.action === 'node.armPlacement') return installed !== undefined && placementSchemaKey(installed) === decoded.params.schemaKey ? installed : undefined
  if (installed !== undefined) return undefined
  const entry = app.searchCatalog.get().find((entry) => entry.schema.type === decoded.params.type)
  return entry !== undefined && catalogNodeKey(entry) === decoded.params.schemaKey ? entry.schema : undefined
}

function duplicateNodeNames(schemas: readonly Pick<NodeSchema, 'type' | 'displayName'>[]): ReadonlySet<string> {
  const owner = new Map<string, string>()
  const duplicates = new Set<string>()
  for (const schema of schemas) {
    const prior = owner.get(schema.displayName)
    if (prior !== undefined && prior !== schema.type) duplicates.add(schema.displayName)
    else if (prior === undefined) owner.set(schema.displayName, schema.type)
  }
  return duplicates
}

export function runSearchAction(app: AppState, action: SearchAction): boolean | Promise<boolean> {
  if (action.kind === 'command') {
    const tab = app.activeTab()
    return tab === undefined ? false
      : Promise.resolve(app.dispatchTo(tab, action.invocation)).then((outcome) => outcome.ok)
  }
  const decoded = decodeSearchHostAction(action)
  if (decoded === undefined) return false
  if (decoded.action === 'command.run') {
    const command = app.commands.get(decoded.params.id)
    if (!command) return false
    command.run()
    return true
  }
  else if (decoded.action === 'settings.open') {
    app.openSettings({ category: decoded.params.category, id: decoded.params.id ?? '' })
    return true
  }
  else if (decoded.action === 'tab.activate') {
    const id = decoded.params.id
    if (!app.tabs.get().some((tab) => tab.id === id)) return false
    app.activeTabId.set(id)
    return true
  }
  else if (decoded.action === 'node.armPlacement') {
    return app.canvasBridge.get()?.armNodePlacement(decoded.params.type, {
      schemaKey: decoded.params.schemaKey,
      backendId: decoded.params.backendId,
    }) ?? false
  }
  else if (decoded.action === 'blueprint.armPlacement') {
    return app.canvasBridge.get()?.armBlueprintPlacement?.(decoded.params.type, decoded.params.backendId) ?? false
  }
  else if (decoded.action === 'workflow.open') {
    return app.openFromLibrary(decoded.params.id, decoded.params.backendId)
  }
  else if (decoded.action === 'node.previewInstall') {
    const schema = searchNodeSchema(app, decoded)
    const tab = app.activeTab()
    if (schema === undefined || tab === undefined) return false
    const registry = app.registryForTab(tab)
    if (registry?.resolve(schema.type) !== undefined) return false
    const entry = app.searchCatalog.get().find((entry) => entry.schema === schema)
    if (entry === undefined || registry?.packs?.has(entry.pack.name)) return false
    app.nodeInstallRequest.set({ ...entry, backendId: decoded.params.backendId })
    return true
  }
  return false
}
