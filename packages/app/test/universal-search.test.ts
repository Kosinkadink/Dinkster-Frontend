import { prepareWorkflowApp } from './fixtures/workflow-app.js'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import { createSignal, DINKSTER_SCHEMA_WIRE_VERSION, parseDinksterSchema, type DinksterNodesPayload, type SearchResult } from '@dinkster/core'
import { buildDinksterRegistry } from '@dinkster/client'
import { AppState } from '../src/app-state.js'
import { SettingsRegistry } from '../src/settings.js'
import { nodeSearchDetail, recordSearchRecent, registerCoreSearchProviders, runSearchAction, SEARCH_RECENTS_SETTING, searchRecents } from '../src/universal-search.js'

beforeAll(() => { Object.defineProperty(globalThis, 'location', { value: new URL('http://localhost/'), configurable: true }) })

const settings = () => {
  const values = new Map<string, string>()
  const registry = new SettingsRegistry({ getItem: (key) => values.get(key) ?? null, setItem: (key, value) => void values.set(key, value) })
  registry.register({ id: SEARCH_RECENTS_SETTING, name: 'Recents', type: 'string', defaultValue: '[]' })
  return registry
}

describe('universal search model', () => {
  it('distinguishes duplicate node display names without changing canonical result identity', () => {
    const schemas = [
      { type: 'dinkster.preview_any', displayName: 'Preview as Text', category: 'utilities', pack: 'core' },
      { type: 'comfy.PreviewAny', displayName: 'Preview as Text', category: 'comfy/utilities', pack: 'comfy' },
      { type: 'SAVE_TARGET', displayName: 'Save Target', category: 'utilities', pack: 'core' },
    ] as const
    const packs = new Map([
      ['core', { displayName: 'Dinkster Core' }],
      ['comfy', { displayName: 'ComfyUI' }],
    ])
    const duplicates = new Set(['Preview as Text'])

    expect(nodeSearchDetail(schemas[0], duplicates, packs)).toBe('Dinkster Core - utilities - dinkster.preview_any')
    expect(nodeSearchDetail(schemas[1], duplicates, packs)).toBe('ComfyUI - comfy/utilities - comfy.PreviewAny')
    expect(nodeSearchDetail(schemas[2], duplicates, packs)).toBe('utilities')
    expect(schemas.map((schema) => schema.type)).toEqual(['dinkster.preview_any', 'comfy.PreviewAny', 'SAVE_TARGET'])
  })

  it('persists unique, capped frecency activations', () => {
    const registry = settings()
    for (let i = 0; i < 25; i++) recordSearchRecent(registry, `item-${i}`)
    recordSearchRecent(registry, 'item-10')
    expect(searchRecents(registry)).toHaveLength(20)
    expect(searchRecents(registry)[0]).toBe('item-10')
    expect(new Set(searchRecents(registry)).size).toBe(20)
  })
  it('commands provider displays the effective shortcut including overrides', () => {
    const app = prepareWorkflowApp(new AppState()); app.keybindings.set('search.open', 'Alt+K')
    const dispose = registerCoreSearchProviders(app)
    const provider = app.searchRegistry.list().find((item) => item.id === 'core.commands')!
    const rows = provider.query('Search Dinkster', { selection: { nodes: [] }, signal: new AbortController().signal }) as readonly SearchResult[]
    expect(rows.find((row) => row.id === 'search.open')?.detail).toBe('alt+k')
    dispose.forEach((fn) => fn())
  })
  it('commands provider discovers and activates Customize layout', () => {
    const app = prepareWorkflowApp(new AppState()); const dispose = registerCoreSearchProviders(app)
    const provider = app.searchRegistry.list().find((item) => item.id === 'core.commands')!
    const rows = provider.query('Customize layout', { selection: { nodes: [] }, signal: new AbortController().signal }) as readonly SearchResult[]
    const row = rows.find((item) => item.id === 'layout.customize')!
    expect(row.title).toBe('Customize layout')
    expect(runSearchAction(app, row.action)).toBe(true)
    expect(app.layoutMenuRequests.get()).toBe(1)
    dispose.forEach((fn) => fn())
  })
  it('commands provider opens the Machines panel for runtime settings discovery', () => {
    const app = prepareWorkflowApp(new AppState()); const dispose = registerCoreSearchProviders(app)
    const unregister = app.panels.register({
      id: 'backends', title: 'Machines', placement: 'dock', allowedPlacements: ['dock'], order: 1,
      component: () => undefined,
    })
    const provider = app.searchRegistry.list().find((item) => item.id === 'core.commands')!
    const rows = provider.query('Open machines', { selection: { nodes: [] }, signal: new AbortController().signal }) as readonly SearchResult[]
    const row = rows.find((item) => item.id === 'backend.open')!
    expect(runSearchAction(app, row.action)).toBe(true)
    expect(app.dock.effective().zones.left).toMatchObject({
      sections: [{ activeTab: 'backends' }],
      open: true,
    })
    unregister()
    dispose.forEach((fn) => fn())
  })
  it('settings provider reuses the index action and opens focused category request', () => {
    const app = prepareWorkflowApp(new AppState()); const dispose = registerCoreSearchProviders(app)
    const provider = app.searchRegistry.list().find((item) => item.id === 'core.settings')!
    const rows = provider.query('grid', { selection: { nodes: [] }, signal: new AbortController().signal }) as readonly SearchResult[]
    const row = rows.find((item) => item.id === 'canvas.grid.visible')!
    runSearchAction(app, row.action)
    expect(app.modalPanel.get()).toBe('settings')
    expect(app.settingsOpenRequest.get()).toEqual({ category: 'canvas.grid', id: 'canvas.grid.visible' })
    expect((provider.query('recent activations', { selection: { nodes: [] }, signal: new AbortController().signal }) as readonly SearchResult[]).some((item) => item.id === SEARCH_RECENTS_SETTING)).toBe(false)
    dispose.forEach((fn) => fn())
  })
  it('tabs provider activation selects the requested tab', async () => {
    const app = prepareWorkflowApp(new AppState()); const before = await app.createWorkflow(); const after = await app.createWorkflow()
    app.activeTabId.set(before.id)
    expect(runSearchAction(app, { kind: 'host', action: 'tab.activate', params: { id: after.id } })).toBe(true)
    expect(app.activeTabId.get()).toBe(after.id)
    expect(runSearchAction(app, { kind: 'host', action: 'tab.activate', params: { id: 'gone' } })).toBe(false)
  })
  it('workflows provider lists saved workflows without loading them and opens the chosen one', async () => {
    const app = prepareWorkflowApp(new AppState())
    const listLibrary = vi.fn(async () => ({ records: [
      { id: 'wf-b', name: 'Portrait upscale', folder: 'clients/acme' },
      { id: 'wf-a', name: 'Portrait base' },
    ] }))
    const principalGeneration = createSignal(0)
    vi.spyOn(app, 'libraryBackend').mockReturnValue({ id: 'engine-1', connection: { listLibrary, principalGeneration } } as never)
    const openFromLibrary = vi.spyOn(app, 'openFromLibrary').mockResolvedValue(true)
    const dispose = registerCoreSearchProviders(app)
    const provider = app.searchRegistry.list().find((item) => item.id === 'core.workflows')!
    const context = { selection: { nodes: [] }, signal: new AbortController().signal }
    expect(await provider.query('', context)).toEqual([])
    expect(listLibrary).not.toHaveBeenCalled()
    const rows = await provider.query('portrait', context) as readonly SearchResult[]
    expect(listLibrary).toHaveBeenCalledWith({ scope: 'local', project: 'default', query: 'portrait', label: 'workflow', limit: 20 })
    expect(rows.map((item) => [item.title, item.detail])).toEqual([['Portrait upscale', 'clients/acme'], ['Portrait base', undefined]])
    expect(rows[0]!.score).toBeGreaterThan(rows[1]!.score)
    expect(provider.cached?.('portrait', context)).toBe(rows)
    expect(provider.cached?.('landscape', context)).toBeUndefined()
    const refreshed = await provider.query('portrait', context) as readonly SearchResult[]
    expect(refreshed[0]).toBe(rows[0])
    listLibrary.mockRejectedValueOnce(new Error('/private/library'))
    await expect(provider.query('portrait', context)).rejects.toThrow('/private/library')
    expect(provider.cached?.('portrait', context)).toBeUndefined()
    await provider.query('portrait', context)
    principalGeneration.set(1)
    expect(provider.cached?.('portrait', context)).toBeUndefined()
    expect(await runSearchAction(app, rows[1]!.action)).toBe(true)
    expect(openFromLibrary).toHaveBeenCalledWith('wf-a', 'engine-1')
    dispose.forEach((fn) => fn())
    app.dispose()
  })
  it('blueprints provider lists the blueprints node search lists and arms the chosen one, not a node', () => {
    const app = prepareWorkflowApp(new AppState())
    const entry = (type: string, name: string, pack: string) => ({
      type, name, category: pack, pack, kind: 'blueprint' as const, fields: [{ text: name, weight: 3 }, { text: pack, weight: 1 }],
    })
    const armBlueprintPlacement = vi.fn(() => true)
    const armNodePlacement = vi.fn(() => true)
    app.canvasBridge.set({
      blueprintEntries: () => [entry('blueprint:dev/upscale-2x', 'Upscale 2x', 'Dev'), entry('blueprint:saved/wf-9', 'Upscale and sharpen', 'This project')],
      armBlueprintPlacement, armNodePlacement, selectedNodes: () => [],
    } as never)
    const dispose = registerCoreSearchProviders(app)
    const provider = app.searchRegistry.list().find((item) => item.id === 'core.blueprints')!
    const rows = provider.query('upscale', { selection: { nodes: [] }, signal: new AbortController().signal }) as readonly SearchResult[]
    expect(rows.map((row) => row.title).sort()).toEqual(['Upscale 2x', 'Upscale and sharpen'])
    const saved = rows.find((row) => row.title === 'Upscale and sharpen')!
    expect(saved.preview?.fields).toEqual([{ label: 'Where', value: 'Blueprint - This project' }])
    expect(runSearchAction(app, saved.action)).toBe(true)
    expect(armBlueprintPlacement).toHaveBeenCalledWith('blueprint:saved/wf-9', app.backendForTab(app.activeTab()!).id)
    expect(armNodePlacement).not.toHaveBeenCalled()
    dispose.forEach((fn) => fn())
  })
  it('nodes provider emits placement actions that survive strict host-action decoding', () => {
    // Real catalog schemas serialize far past the search contract's string
    // param cap; the emitted schemaKey must stay a short digest or every
    // activation dies inside decodeSearchHostAction.
    const INT = { kind: 'concrete', types: ['INT'] }
    const nodesPayload: DinksterNodesPayload = {
      dinkster: { version: 'test', schemaWire: DINKSTER_SCHEMA_WIRE_VERSION },
      nodes: {
        'comfy.EmptyImage': {
          nodeType: 'comfy.EmptyImage', schemaVersion: DINKSTER_SCHEMA_WIRE_VERSION, version: 1, displayName: 'Empty Image',
          category: 'comfy/image', description: '', idempotent: true, aliases: ['EmptyImage'], pack: 'comfy',
          body: [
            ...['width', 'height', 'batch_size', 'color'].map((id) => ({ kind: 'input', id, type: INT, required: false, default: id === 'batch_size' ? 1 : id === 'color' ? 0 : 512 })),
            { kind: 'output', id: 'image', type: { kind: 'concrete', types: ['comfy.IMAGE'] } },
          ],
        },
      },
    }
    const app = prepareWorkflowApp(new AppState())
    const backend = app.backends.get()[0]!
    backend.registry.set(buildDinksterRegistry(backend.id, nodesPayload))
    const armNodePlacement = vi.fn(() => true)
    app.canvasBridge.set({ armNodePlacement } as never)
    const dispose = registerCoreSearchProviders(app)
    const provider = app.searchRegistry.list().find((item) => item.id === 'core.nodes')!
    const rows = provider.query('Empty Image', { selection: { nodes: [] }, signal: new AbortController().signal }) as readonly SearchResult[]
    const row = rows.find((item) => item.id === 'comfy.EmptyImage')!
    expect(runSearchAction(app, row.action)).toBe(true)
    expect(armNodePlacement).toHaveBeenCalledWith('comfy.EmptyImage', {
      schemaKey: expect.stringMatching(/^[0-9a-f]{16}$/) as string,
      backendId: backend.id,
    })
    dispose.forEach((fn) => fn())
  })
  it('finds installed presets by their own names and keeps their placement identity', async () => {
    const app = prepareWorkflowApp(new AppState())
    await app.createWorkflow()
    const schema = parseDinksterSchema('test.merge', { schemaVersion: DINKSTER_SCHEMA_WIRE_VERSION,
      version: 1, displayName: 'Merge blocks', category: 'models', body: [] }).schema!
    const entry = { type: 'preset:test.merge/SD1', name: 'Merge SD1', category: 'models', kind: 'node' as const,
      schema, preset: { target: schema.type, from: 'SD1' }, fields: [{ text: 'Merge SD1', weight: 3 }] }
    const armNodePlacement = vi.fn((_type: string) => true)
    app.canvasBridge.set({ armNodePlacement, presetEntries: () => [entry] } as never)
    const dispose = registerCoreSearchProviders(app)
    const provider = app.searchRegistry.list().find((item) => item.id === 'core.nodes')!
    const rows = provider.query('Merge SD1', { selection: { nodes: [] }, signal: new AbortController().signal }) as readonly SearchResult[]
    expect(rows.map((row) => [row.id, row.title])).toEqual([[entry.type, entry.name]])
    expect(runSearchAction(app, rows[0]!.action)).toBe(true)
    expect(armNodePlacement.mock.calls[0]?.[0]).toBe(entry.type)
    dispose.forEach((fn) => fn())
  })
  it('rejects malformed host actions before settings or canvas effects', () => {
    const app = prepareWorkflowApp(new AppState())
    const armNodePlacement = vi.fn(() => true)
    app.canvasBridge.set({ armNodePlacement } as never)
    const initialRequest = app.settingsOpenRequest.get()
    const initialModal = app.modalPanel.get()

    expect(runSearchAction(app, {
      kind: 'host', action: 'node.armPlacement',
      params: { type: 7, schemaKey: {}, backendId: [] },
    } as never)).toBe(false)
    expect(runSearchAction(app, {
      kind: 'host', action: 'node.armPlacement',
      params: { type: undefined, schemaKey: undefined, backendId: undefined },
    } as never)).toBe(false)
    expect(runSearchAction(app, {
      kind: 'host', action: 'settings.open',
      params: { category: 7, id: [] },
    } as never)).toBe(false)
    expect(runSearchAction(app, {
      kind: 'host', action: 'settings.open',
      params: { category: undefined },
    } as never)).toBe(false)
    expect(runSearchAction(app, {
      kind: 'host', action: 'settings.open',
      params: { category: 'General', extra: 'unowned' },
    } as never)).toBe(false)
    expect(armNodePlacement).not.toHaveBeenCalled()
    expect(app.settingsOpenRequest.get()).toBe(initialRequest)
    expect(app.modalPanel.get()).toBe(initialModal)
  })
  it('searches preview-only catalog nodes, rejects stale actions, and gives installed schemas precedence', () => {
    const app = new AppState()
    const backend = app.backends.get()[0]!
    backend.registry.set(buildDinksterRegistry(backend.id, { schemaVersion: DINKSTER_SCHEMA_WIRE_VERSION, nodes: {}, packs: {} }))
    const armNodePlacement = vi.fn(() => true)
    app.canvasBridge.set({ armNodePlacement } as never)
    const schema = parseDinksterSchema('image.resize', { schemaVersion: DINKSTER_SCHEMA_WIRE_VERSION, body: [], displayName: 'Resize', searchTerms: ['resample'], pack: 'image-tools' }).schema!
    const pack = { name: 'image-tools', publisher: 'dinkster' as const, version: '1.10.0', displayName: 'Image Tools', platforms: ['linux'], url: '', digest: '' }
    const dispose = registerCoreSearchProviders(app)
    const query = () => app.searchRegistry.list().find((provider) => provider.id === 'core.nodes')!.query('resample', { selection: { nodes: [] }, signal: new AbortController().signal }) as readonly SearchResult[]
    expect(query()).toEqual([])
    app.searchCatalog.set([{ schema, pack }])
    const row = query()[0]!
    expect(row.detail).toBe('Not installed')
    expect(row.preview?.fields?.[0]?.value).toContain('Image Tools')
    const packQuery = (text: string) => app.searchRegistry.list().find((provider) => provider.id === 'core.nodes')!.query(text, { selection: { nodes: [] }, signal: new AbortController().signal }) as readonly SearchResult[]
    expect(packQuery('Image Tools').map((item) => item.id)).toEqual([schema.type])
    app.searchCatalog.set([{ schema, pack: { ...pack, displayName: 'Canvas Helpers' } }])
    expect(packQuery('Canvas Helpers').map((item) => item.id)).toEqual([schema.type])
    expect(packQuery('Image Tools')).toEqual([])
    app.searchCatalog.set([{ schema, pack }])
    expect(backend.registry.get()!.resolve(schema.type)).toBeUndefined()
    expect(runSearchAction(app, row.action)).toBe(true)
    expect(app.nodeInstallRequest.get()?.pack.name).toBe('image-tools')
    expect(armNodePlacement).not.toHaveBeenCalled()
    app.nodeInstallRequest.set(undefined)
    app.searchCatalog.set([{ pack, schema: { ...schema, displayName: 'Changed' } }])
    expect(runSearchAction(app, row.action)).toBe(false)
    app.searchCatalog.set([{ schema, pack }])
    app.registerSchemas([schema])
    expect(query()).toHaveLength(1)
    expect(query()[0]!.action).toMatchObject({ action: 'node.armPlacement' })
    expect(query()[0]!.detail).not.toContain('Not installed')
    expect(runSearchAction(app, row.action)).toBe(false)
    dispose.forEach((fn) => fn())
  })
})
