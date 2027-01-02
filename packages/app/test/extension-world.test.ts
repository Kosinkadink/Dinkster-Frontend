import { prepareWorkflowApp } from './fixtures/workflow-app.js'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { buildDinksterRegistry, type DinksterSubmitResult } from '@dinkster/client'
import { asConnectionId, asPromptId, createMenuRegistry, createSearchRegistry, createSignal, type EffectiveExtensionSnapshot, type ExtensionEvent, type ExtensionHostOptions, type FrontendContributionKind, type FrontendPrivilege, type NodeDecorationContribution, type VirtualNodeKind } from '@dinkster/core'
import { createTextWidgetEditorExtensionRegistry, createWidgetRegistry, type TextWidgetEditorExtension } from '@dinkster/widgets'
import { ExtensionWorld, type FrontendActivationContext } from '../src/extension-world.js'
import { HostUiContributionRegistry } from '../src/host-ui.js'
import { CommandRegistry, KeybindingRegistry, SettingsRegistry } from '../src/settings.js'
import { AppState, type Backend, type Tab } from '../src/app-state.js'
import { createWorkflowApp } from './fixtures/workflow-app.js'

function setup() {
  const settings = new SettingsRegistry(undefined)
  const commands = new CommandRegistry()
  const bindings = new KeybindingRegistry(settings)
  const ui = new HostUiContributionRegistry()
  const text = createTextWidgetEditorExtensionRegistry()
  const search = createSearchRegistry()
  const editors: unknown[] = []
  const editorBindings: unknown[] = []
  const panels: unknown[] = []
  const virtualNodes: VirtualNodeKind[] = []
  const nodeDecorations: NodeDecorationContribution[] = []
  const projected = new Set<string>()
  const project = (id: string, register: () => () => void): (() => void) => {
    const unregister = register()
    projected.add(id)
    return () => {
      projected.delete(id)
      unregister()
    }
  }
  const target: ExtensionHostOptions<TextWidgetEditorExtension> = {
    menus: createMenuRegistry(), widgets: createWidgetRegistry(), changedSignal: createSignal(0),
    registerSetting: (value) => project(value.id, () => settings.register(value)),
    registerCommand: (value) => commands.register(value),
    registerKeybinding: (value) => project(value.command, () => bindings.register(value)),
    registerHostUi: (...args) => ui.register(...args),
    invalidateHostUi: (id) => ui.invalidate(id),
    registerTextEditorExtension: (value) => project(value.id, () => text.register(value)),
    registerSearchProvider: (value) => search.register(value),
    registerEditor: (value) => { editors.push(value); return () => { editors.splice(editors.indexOf(value), 1) } },
    registerEditorBinding: (value) => { editorBindings.push(value); return () => { editorBindings.splice(editorBindings.indexOf(value), 1) } },
    registerPanel: (value) => project(value.id, () => { panels.push(value); return () => { panels.splice(panels.indexOf(value), 1) } }),
    registerVirtualNode: (value) => { virtualNodes.push(value); return () => { virtualNodes.splice(virtualNodes.indexOf(value), 1) } },
    registerNodeDecoration: (value) => { nodeDecorations.push(value); return () => { nodeDecorations.splice(nodeDecorations.indexOf(value), 1) } },
  }
  return { target, commands, bindings, ui, editors, editorBindings, panels, virtualNodes, nodeDecorations, projected }
}

const digest = `sha256:${'a'.repeat(64)}`
function snapshotFor(kind: FrontendContributionKind, privilege: FrontendPrivilege): EffectiveExtensionSnapshot {
  return {
    format: 'dinkster.extension-snapshot', version: 1, frontendApi: '1.0.0', extensions: [{
      id: 'demo', version: '1.0.0', packageDigest: digest, contributionIds: [], selectorResolutions: [], serviceProviders: [], capabilities: [], behaviorConfiguration: [],
      events: [{ name: 'demo.event', payload: { value: 'integer' } }],
      frontend: [{ id: 'demo.entry', moduleUrl: `/api/extension-assets/demo/${digest}/demo.entry.js`, moduleDigest: digest, authorizedPrivileges: [privilege],
        contributions: [{ id: 'demo.contribution', kind, ...(kind === 'eventConsumer' ? { event: 'demo.event' } : {}) }],
      }],
    }],
  }
}

const extensionEvent = (seq: number): ExtensionEvent => ({
  kind: 'extensionEvent', execution: { connection: asConnectionId('a'), prompt: asPromptId('job') }, timestamp: 0,
  extensionSnapshotDigest: digest, event: 'demo.event', pack: 'demo', schemaVersion: 1, data: { value: seq }, seq,
})

async function openNativeFixture(app: AppState): Promise<Tab> {
  expect((await app.openDocument({
    format: 'dinkster-workflow', formatVersion: 1, lineage: 'extension-world-native', root: 'g0',
    graphs: { g0: {
      id: 'g0', name: 'root', nextOrdinal: 3,
      nodes: {
        n0: { id: 'n0', type: 'comfy.EmptyImage', values: { width: 64, height: 64, batch_size: 1, color: 0 } },
        n1: { id: 'n1', type: 'comfy.PreviewImage', values: {} },
      },
      links: { l2: { id: 'l2', from: { node: 'n0', port: 'image' }, to: { node: 'n1', port: 'images' } } },
      nets: {}, reroutes: {},
    } },
    view: { graphs: {} },
  }, 'Native extension fixture'))).toEqual([])
  return app.activeTab()!
}

describe('connection extension worlds', () => {

  it('starts a pack enabled after loading with its saved switch off and retains feature preferences', async () => {
    const { target, projected } = setup()
    const world = new ExtensionWorld(asConnectionId('a'), digest, {
      ...target,
      initialGates: { packs: { demo: false }, categories: {}, contributions: { 'demo.other': false } },
    })
    const snapshot = snapshotFor('setting', 'app-workflow')
    const entry = snapshot.extensions[0]!.frontend![0]!
    const extended = { ...snapshot, extensions: [{ ...snapshot.extensions[0]!, frontend: [entry, { ...entry,
      id: 'demo.other-entry', moduleUrl: `${entry.moduleUrl}.other`,
      contributions: [{ id: 'demo.other', kind: 'setting' as const }],
    }] }] }
    const load = async () => ({ frontendExtension: { activate(context: FrontendActivationContext) {
      for (const { id } of context.contributions) context.setting(id, {
        id, name: id, type: 'boolean', defaultValue: true,
      })
    } } })
    world.select(true)
    await world.activate(extended, '', [], load)
    expect([...projected]).toEqual([])
    world.host.setPackEnabled('demo', true)
    await vi.waitFor(() => expect([...projected]).toEqual(['demo.contribution']))
    world.host.setContributionEnabled('demo.contribution', false)
    world.host.setContributionEnabled('demo.other', true)
    await vi.waitFor(() => expect([...projected]).toEqual(['demo.other']))
    world.host.setPackEnabled('demo', false)
    expect([...projected]).toEqual([])
    world.host.setPackEnabled('demo', true)
    expect([...projected]).toEqual(['demo.other'])
    world.dispose()
    expect([...projected]).toEqual([])
  })

  it('projects node decorations only from the selected extension world', async () => {
    const { target, nodeDecorations } = setup()
    const world = new ExtensionWorld(asConnectionId('a'), digest, target)
    await world.activate(snapshotFor('nodeDecoration', 'graph-editor-canvas'), '', [], async () => ({
      frontendExtension: { activate(context: FrontendActivationContext) {
        context.nodeDecoration('demo.contribution', {
          id: 'demo.contribution',
          decorate: (node) => node.id === 'proof'
            ? { badges: [{ id: 'demo.proof', glyph: 'Pack', variant: 'label', interactive: false, color: '#7b3fb2' }] }
            : undefined,
        })
      } },
    }))
    expect(nodeDecorations).toEqual([])
    world.select(true)
    expect(nodeDecorations.map((decoration) => decoration.id)).toEqual(['demo.contribution'])
    world.select(false)
    expect(nodeDecorations).toEqual([])
  })

  it.each([
    {
      kind: 'setting', privilege: 'app-workflow',
      register: (context: FrontendActivationContext, id: string) => context.setting(id, {
        id, name: 'Demo setting', type: 'boolean', defaultValue: false,
      }),
    },
    {
      kind: 'keybinding', privilege: 'app-workflow',
      register: (context: FrontendActivationContext, id: string) => context.keybinding(id, {
        command: id, combo: 'Ctrl+K',
      }),
    },
    {
      kind: 'panel', privilege: 'app-workflow',
      register: (context: FrontendActivationContext, id: string) => context.panel(
        id,
        'sidebar.left',
        () => ({ version: 1, root: { kind: 'text', key: 'demo', text: 'Demo panel' } }),
      ),
    },
    {
      kind: 'textEditorExtension', privilege: 'schema-widget',
      register: (context: FrontendActivationContext, id: string) => context.textEditorExtension(id, {
        id, supports: () => true, complete: () => [],
      }),
    },
  ] as const)('accepts a declared $kind and rejects an undeclared use of the same door', async ({ kind, privilege, register }) => {
    const declared = setup()
    const declaredWorld = new ExtensionWorld(asConnectionId('a'), digest, declared.target)
    await declaredWorld.activate(snapshotFor(kind, privilege), '', [], async () => ({
      frontendExtension: { activate(context: FrontendActivationContext) {
        register(context, 'demo.contribution')
      } },
    }))
    expect(declaredWorld.host.packs()[0]?.registered).toBe(true)
    expect(declared.projected).not.toContain('demo.contribution')
    declaredWorld.select(true)
    expect(declared.projected).toContain('demo.contribution')
    declaredWorld.dispose()
    expect(declared.projected).not.toContain('demo.contribution')

    const undeclared = setup()
    const undeclaredWorld = new ExtensionWorld(asConnectionId('b'), digest, undeclared.target)
    await undeclaredWorld.activate(snapshotFor(kind, privilege), '', [], async () => ({
      frontendExtension: { activate(context: FrontendActivationContext) {
        register(context, 'demo.contribution')
        try { register(context, 'demo.undeclared') } catch {}
      } },
    }))
    expect(undeclaredWorld.host.packs()[0]?.registered).toBe(false)
    expect(undeclaredWorld.diagnostics.map((diagnostic) => diagnostic.code)).toEqual([
      'extension.activate-failed',
      'extension.rollback-complete',
    ])
    expect(undeclared.projected).toEqual(new Set())
    undeclaredWorld.dispose()
  })

  it('projects a virtual node through the selected pack world and removes it on disposal', async () => {
    const { target, virtualNodes } = setup()
    const world = new ExtensionWorld(asConnectionId('a'), digest, target)
    const kind: VirtualNodeKind = {
      id: 'demo.contribution', title: 'Callout', defaultValues: { text: '' },
      schema: {
        type: 'demo.contribution', virtual: true, displayName: 'Callout', category: 'Notes', source: 'v3', isOutputNode: false,
        body: [{ kind: 'input', id: 'text', type: { kind: 'concrete', name: 'STRING' }, optional: true, widget: { widgetType: 'STRING', options: {} } }],
      },
      render: (node) => ({ text: String(node.values['text'] ?? ''), format: 'plain' }),
    }
    await world.activate(snapshotFor('virtualNode', 'graph-editor-canvas'), '', [], async () => ({
      frontendExtension: { activate(context: FrontendActivationContext) {
        context.virtualNode(kind.id, kind)
      } },
    }))
    world.select(true)
    expect(virtualNodes).toEqual([kind])
    world.dispose()
    expect(virtualNodes).toEqual([])
  })

  it.each([
    ['widgetKind', 'schema-widget'], ['menu', 'graph-editor-canvas'], ['virtualNode', 'graph-editor-canvas'],
    ['setting', 'app-workflow'], ['eventConsumer', 'event-consumer'],
  ] as const)('restricts %s before importing code without widening another privilege', async (kind, privilege) => {
    const { target } = setup()
    const world = new ExtensionWorld(asConnectionId('a'), digest, target)
    const load = vi.fn()
    await world.activate(snapshotFor(kind, privilege), '', [privilege], load)
    expect(load).not.toHaveBeenCalled()
    expect(world.host.packs()[0]?.registered).toBe(true)
    expect(world.host.packs()[0]?.contributions[0]?.active).toBe(false)
    const unauthorized = new ExtensionWorld(asConnectionId('b'), digest, target)
    await unauthorized.activate(snapshotFor(kind, privilege === 'event-consumer' ? 'app-workflow' : 'event-consumer'), '', [], load)
    expect(load).not.toHaveBeenCalled()
    expect(unauthorized.host.packs()[0]?.registered).toBe(false)
    world.dispose()
    unauthorized.dispose()
  })

  it.each(['workflowObserver', 'futureKind'])('skips an unimplemented or unknown %s contribution while activating its sibling', async (kind) => {
    const { target, commands } = setup()
    const report = vi.fn()
    const world = new ExtensionWorld(asConnectionId('a'), digest, target, report)
    const base = snapshotFor('command', 'app-workflow')
    const pack = base.extensions[0]!
    const entry = pack.frontend![0]!
    await world.activate({ ...base, extensions: [{ ...pack, frontend: [{ ...entry, contributions: [
      ...entry.contributions, { id: 'demo.skipped', kind },
    ] as typeof entry.contributions }] }] }, '', [], async () => ({
      frontendExtension: { activate(context: FrontendActivationContext) {
        context.command('demo.contribution', { id: 'demo.contribution', label: 'Active', run() {} })
      } },
    }))
    world.select(true)
    expect(commands.get('demo.contribution')?.label).toBe('Active')
    expect(world.host.packs()[0]?.contributions.map((item) => item.decl.id)).toEqual(['demo.contribution'])
    expect(report).toHaveBeenCalledWith(expect.objectContaining({
      severity: 'warning', code: 'extension.contribution-kind-skipped',
      message: expect.stringContaining(`'${kind}'`),
    }))
    world.dispose()
  })

  it('delivers only declared producer events asynchronously and cancels queued delivery on gate changes', async () => {
    const { target } = setup()
    const world = new ExtensionWorld(asConnectionId('a'), digest, target)
    const received: ExtensionEvent[] = []
    await world.activate(snapshotFor('eventConsumer', 'event-consumer'), '', [], async () => ({
      frontendExtension: { activate(context: FrontendActivationContext) {
        expect(Object.isFrozen(context.identity)).toBe(true)
        context.eventConsumer('demo.contribution', (event) => received.push(event))
      } },
    }))
    world.deliver({ ...extensionEvent(0), pack: 'wrong' })
    world.deliver({ ...extensionEvent(0), execution: { connection: asConnectionId('b'), prompt: asPromptId('job') } })
    world.deliver({ ...extensionEvent(0), extensionSnapshotDigest: 'wrong' })
    world.deliver(extensionEvent(1))
    expect(received).toEqual([])
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(received.map((event) => event.seq)).toEqual([1])
    world.deliver(extensionEvent(2))
    world.host.setContributionEnabled('demo.contribution', false)
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(received.map((event) => event.seq)).toEqual([1])
    world.host.setContributionEnabled('demo.contribution', true)
    for (let seq = 3; seq < 103; seq++) world.deliver(extensionEvent(seq))
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(received.map((event) => event.seq)).toEqual([1, ...Array.from({ length: 64 }, (_, index) => index + 39)])
    world.dispose()
    world.deliver(extensionEvent(103))
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(received).toHaveLength(65)
  })

  it('rolls back a caught scope violation instead of admitting sibling registrations', async () => {
    const { target } = setup()
    const world = new ExtensionWorld(asConnectionId('a'), digest, target)
    await world.activate(snapshotFor('eventConsumer', 'event-consumer'), '', [], async () => ({
      frontendExtension: { activate(context: FrontendActivationContext) {
        context.eventConsumer('demo.contribution', () => {})
        try { context.command('demo.command', { id: 'demo.command', label: 'Forbidden', run() {} }) } catch {}
      } },
    }))
    expect(world.host.packs()[0]?.registered).toBe(false)
    expect(world.diagnostics.map((diagnostic) => diagnostic.code)).toEqual(['extension.activate-failed', 'extension.rollback-complete'])
    world.dispose()
  })

  it('does not activate a module that finishes loading after disposal', async () => {
    const { target } = setup()
    const world = new ExtensionWorld(asConnectionId('a'), digest, target)
    let resolve!: (value: unknown) => void
    const activate = vi.fn()
    const loading = world.activate(snapshotFor('eventConsumer', 'event-consumer'), '', [], () => new Promise((done) => { resolve = done }))
    world.dispose()
    resolve({ frontendExtension: { activate } })
    await loading
    expect(activate).not.toHaveBeenCalled()
    expect(world.host.packs()).toEqual([])
  })

  it.each(['GET', 'POST'] as const)('confines %s queries to typed own-pack snapshot routes and tears them down', async (method) => {
    const { target, ui } = setup()
    const world = new ExtensionWorld(asConnectionId('a'), digest, target)
    const originalLocation = Object.getOwnPropertyDescriptor(globalThis, 'location')
    Object.defineProperty(globalThis, 'location', { configurable: true, writable: true, value: { href: 'http://test/', origin: 'http://test' } })
    const fetch = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('{"count":4}', { headers: {
      'Content-Type': 'application/json', 'X-Dinkster-Extension-Snapshot': digest,
    } }))
    let context!: FrontendActivationContext
    const base = snapshotFor('hostUi', 'app-workflow')
    const input = method === 'POST' ? { count: 4 } : {}
    try {
      await world.activate({ ...base, extensions: [{ ...base.extensions[0]!, routes: [{
        id: 'policy', method, handler: 'demo:policy', request: method === 'POST' ? { count: 'integer' } : {}, response: { count: 'integer' },
      }] }] }, '/a', [], async () => ({ frontendExtension: { activate(api: FrontendActivationContext) {
        context = api
        api.hostUi('demo.contribution', 'status.trailing', () => ({ version: 1, root: { kind: 'text', key: 'text', text: 'Preview' } }))
      } } }))
      world.select(true)
      const before = ui.list('status.trailing')[0]
      context.invalidateHostUi('demo.contribution')
      expect(ui.list('status.trailing')[0]).not.toBe(before)
      expect(() => context.invalidateHostUi('other.contribution')).toThrow('cannot invalidate')
      await expect(context.queryRoute('other.policy', { count: 4 })).rejects.toThrow('undeclared own-pack')
      await expect(context.queryRoute('policy', { count: 4.5 })).rejects.toThrow('undeclared own-pack')
      expect(fetch).not.toHaveBeenCalled()
      const result = await context.queryRoute('policy', input)
      expect(result).toEqual({ count: 4 })
      expect(Object.isFrozen(result)).toBe(true)
      expect(fetch).toHaveBeenCalledTimes(1)
      const [url, init] = fetch.mock.calls[0]!
      expect(String(url)).toBe('http://test/a/api/extensions/demo/routes/policy')
      expect(init?.method).toBe(method)
      expect(new Headers(init?.headers).get('If-Match')).toBe(digest)
      expect(init?.body).toBe(method === 'POST' ? '{"count":4}' : undefined)
      fetch.mockResolvedValueOnce(new Response('{"count":4}', { headers: { 'Content-Type': 'application/json', 'X-Dinkster-Extension-Snapshot': 'other' } }))
      await expect(context.queryRoute('policy', input)).rejects.toThrow('unpaired response')
      fetch.mockResolvedValueOnce(new Response('{"count":"bad"}', { headers: { 'Content-Type': 'application/json', 'X-Dinkster-Extension-Snapshot': digest } }))
      await expect(context.queryRoute('policy', input)).rejects.toThrow('does not match')
      let requestStarted!: () => void
      const started = new Promise<void>((resolve) => { requestStarted = resolve })
      fetch.mockImplementationOnce((_url, init) => new Promise((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(new Error('cancelled')), { once: true })
        requestStarted()
      }))
      const pending = context.queryRoute('policy', input)
      await started
      world.dispose()
      await expect(pending).rejects.toThrow('cancelled')
      expect(init?.signal?.aborted).toBe(true)
      expect(() => context.invalidateHostUi('demo.contribution')).not.toThrow()
    } finally {
      world.dispose()
      fetch.mockRestore()
      if (originalLocation) Object.defineProperty(globalThis, 'location', originalLocation)
      else Reflect.deleteProperty(globalThis, 'location')
    }
  })

  it('never grants a route query or UI invalidation to an event-only consumer', async () => {
    const { target } = setup()
    const world = new ExtensionWorld(asConnectionId('a'), digest, target)
    let context!: FrontendActivationContext
    await world.activate(snapshotFor('eventConsumer', 'event-consumer'), '', [], async () => ({ frontendExtension: { activate(api: FrontendActivationContext) {
      context = api
      api.eventConsumer('demo.contribution', () => {})
    } } }))
    await expect(context.queryRoute('policy')).rejects.toThrow('app-workflow authority')
    expect(() => context.invalidateHostUi('demo.contribution')).toThrow('cannot invalidate')
    world.dispose()
  })

  it('isolates a throwing consumer without blocking sibling queues', async () => {
    const { target } = setup()
    const world = new ExtensionWorld(asConnectionId('a'), digest, target)
    const base = snapshotFor('eventConsumer', 'event-consumer')
    const pack = base.extensions[0]!
    const entry = pack.frontend![0]!
    const consume = vi.fn()
    await world.activate({ ...base, extensions: [{ ...pack, frontend: [{ ...entry, contributions: [
      ...entry.contributions, { id: 'demo.other', kind: 'eventConsumer', event: 'demo.event' },
    ] }] }] }, '', [], async () => ({ frontendExtension: { activate(context: FrontendActivationContext) {
      context.eventConsumer('demo.contribution', () => { throw new Error('bad observer') })
      context.eventConsumer('demo.other', consume)
    } } }))
    world.deliver(extensionEvent(1))
    world.deliver(extensionEvent(2))
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(consume).toHaveBeenCalledTimes(2)
    expect(world.diagnostics.map((item) => item.code)).toEqual(['extension.consumer-failed'])
    world.dispose()
  })

  it('selects the paired connection world when a live tab changes backend', async () => {
    ;(globalThis as { location?: unknown }).location = { protocol: 'http:', host: 'test' }
    const app = prepareWorkflowApp(new AppState())
    try {
      const tab = app.tabs.get()[0]!
      const a = app.addBackend('/a', 'A', false, 'dinkster')!
      const b = app.addBackend('/b', 'B', false, 'dinkster')!
      for (const backend of [a, b]) {
        vi.spyOn(backend, 'refreshDiagnostics').mockImplementation(() => {})
        vi.spyOn(backend.connection, 'fetchSchemas').mockResolvedValue({
          connection: backend.id, hash: 'hash', schemas: new Map(), diagnostics: [], resolve: () => undefined,
          extensionSnapshotPair: {
            digest: `sha256:${'a'.repeat(64)}`,
            snapshot: { format: 'dinkster.extension-snapshot', version: 1, frontendApi: '1.0.0', extensions: [] },
          },
        })
        await app.refreshBackendSchemas(backend)
        app.setTabTarget(tab.id, backend.id)
        expect(app.extensions.register({ id: 'demo', contributions: [{ id: 'demo.command', category: 'command' }] }, (api) => {
          api.command('demo.command', { id: 'demo.command', label: backend.label, run: () => {} })
        })).toEqual([])
        expect(app.commands.get('demo.command')?.label).toBe(backend.label)
      }
      app.setTabTarget(tab.id, a.id)
      expect(app.commands.get('demo.command')?.label).toBe('A')
      app.removeBackend(a.id)
      expect(app.commands.get('demo.command')).toBeUndefined()
      app.setTabTarget(tab.id, b.id)
      expect(app.commands.get('demo.command')?.label).toBe('B')
    } finally {
      app.dispose()
    }
  })

  it('retains the compiled world for a frozen run and disposes it after eviction', async () => {
    ;(globalThis as { location?: unknown }).location = { protocol: 'http:', host: 'test' }
    const app = createWorkflowApp(null)
    try {
      const tab = (await openNativeFixture(app))
      const backend = app.addBackend('/frozen', 'Frozen', false, 'dinkster')!
      const nodes = JSON.parse(readFileSync(new URL('../../core/fixtures/dinkster-nodes-comfy.json', import.meta.url), 'utf8'))
      const registry = buildDinksterRegistry(backend.id, nodes)
      const snapshot: EffectiveExtensionSnapshot = { format: 'dinkster.extension-snapshot', version: 1, frontendApi: '1.0.0', extensions: [] }
      const fetch = vi.spyOn(backend.connection, 'fetchSchemas')
      vi.spyOn(backend, 'refreshDiagnostics').mockImplementation(() => {})
      fetch.mockResolvedValue({ ...registry, extensionSnapshotPair: { digest, snapshot } })
      await app.refreshBackendSchemas(backend)
      app.setTabTarget(tab.id, backend.id)
      const oldHost = app.extensions
      const dispose = vi.fn()
      oldHost.register({ id: 'demo', contributions: [{ id: 'demo.command', category: 'command' }] }, (api) => {
        api.command('demo.command', { id: 'demo.command', label: 'Frozen version', run() {} })
        api.onDispose(dispose)
      })
      const compiled = app.compileTab(tab)
      if (!compiled?.ok) throw new Error('fixture compile failed')
      const ref = { connection: backend.id, prompt: asPromptId('frozen') }
      app.registerRun(tab, ref, compiled.artifact)
      app.store.apply({ kind: 'completed', execution: ref, timestamp: 1 })
      expect(await app.openExecutionView(ref)).toBe(true)
      const frozenTab = app.activeTab()!
      fetch.mockResolvedValue({ ...registry, extensionSnapshotPair: { digest: `sha256:${'b'.repeat(64)}`, snapshot } })
      await app.refreshBackendSchemas(backend)
      expect(app.extensions).toBe(oldHost)
      expect(app.commands.get('demo.command')?.label).toBe('Frozen version')
      expect(dispose).not.toHaveBeenCalled()
      app.activeTabId.set(tab.id)
      expect(app.extensions).not.toBe(oldHost)
      expect(app.commands.get('demo.command')).toBeUndefined()
      app.closeTab(frozenTab.id)
      const now = Date.now()
      for (let i = 0; i < 201; i++) {
        const churn = { connection: backend.id, prompt: asPromptId(`churn-${i}`) }
        app.store.apply({ kind: 'started', execution: churn, timestamp: now + i })
        app.store.apply({ kind: 'completed', execution: churn, timestamp: now + i })
      }
      expect(app.store.get(ref)).toBeUndefined()
      expect(dispose).toHaveBeenCalledTimes(1)
    } finally {
      app.dispose()
      vi.restoreAllMocks()
      vi.unstubAllGlobals()
    }
  })

  it('keeps conflicting versions isolated and switches presentation without reactivation', () => {
    const { target, commands } = setup()
    const a = new ExtensionWorld(asConnectionId('a'), 'snapshot-a', target)
    const b = new ExtensionWorld(asConnectionId('b'), 'snapshot-b', target)
    let activations = 0
    for (const [world, label] of [[a, 'A'], [b, 'B']] as const) {
      expect(world.host.register({ id: 'demo', contributions: [{ id: 'demo.command', category: 'command' }] }, (api) => {
        activations++
        api.command('demo.command', { id: 'demo.command', label, run: () => {} })
      })).toEqual([])
    }
    expect(commands.get('demo.command')).toBeUndefined()
    a.select(true)
    expect(commands.get('demo.command')?.label).toBe('A')
    a.select(false)
    b.select(true)
    expect(commands.get('demo.command')?.label).toBe('B')
    b.select(false)
    a.select(true)
    expect(commands.get('demo.command')?.label).toBe('A')
    expect(activations).toBe(2)
    a.dispose()
    b.dispose()
    expect(commands.get('demo.command')).toBeUndefined()
  })

  it('rolls back failed activation and aborts/disposes only its own instance', () => {
    const { target, commands } = setup()
    const world = new ExtensionWorld(asConnectionId('a'), 'snapshot-a', target)
    const calls: string[] = []
    const diagnostics = world.host.register({ id: 'demo', contributions: [{ id: 'demo.command', category: 'command' }] }, (api) => {
      api.onDispose(() => calls.push(`first:${api.signal.aborted}`))
      api.onDispose(() => calls.push(`second:${api.signal.aborted}`))
      api.command('demo.command', { id: 'demo.command', label: 'Bad', run: () => {} })
      throw new Error('activation failed')
    })
    expect(diagnostics.map((item) => item.code)).toEqual(['extension.activate-failed', 'extension.rollback-complete'])
    world.select(true)
    expect(commands.get('demo.command')).toBeUndefined()
    expect(calls).toEqual(['second:true', 'first:true'])
    world.dispose()
    expect(calls).toHaveLength(2)
  })

  it('projects contribution gates only for the selected world', () => {
    const { target, commands } = setup()
    const world = new ExtensionWorld(asConnectionId('a'), 'snapshot-a', target)
    world.host.register({ id: 'demo', contributions: [{ id: 'demo.command', category: 'command' }] }, (api) => {
      api.command('demo.command', { id: 'demo.command', label: 'A', run: () => {} })
    })
    world.host.setPackEnabled('demo', false)
    world.select(true)
    expect(commands.get('demo.command')).toBeUndefined()
    world.host.setPackEnabled('demo', true)
    expect(commands.get('demo.command')?.label).toBe('A')
    world.select(false)
    world.host.setPackEnabled('demo', false)
    world.host.setPackEnabled('demo', true)
    expect(commands.get('demo.command')).toBeUndefined()
    world.dispose()
  })

  it('projects API 1.1 editor doors only while the snapshot world is selected', async () => {
    const { target, editors, editorBindings, panels } = setup()
    const world = new ExtensionWorld(asConnectionId('a'), digest, target)
    const base = snapshotFor('editor', 'app-workflow')
    const pack = base.extensions[0]!
    const entry = pack.frontend![0]!
    const contributions = [
      { id: 'demo.editor', kind: 'editor' as const },
      { id: 'demo.binding', kind: 'editorBinding' as const },
      { id: 'demo.panel', kind: 'panel' as const },
    ]
    await world.activate({
      ...base,
      frontendApi: '1.1.0',
      extensions: [{ ...pack, frontend: [{ ...entry, contributions }] }],
    }, '', [], async () => ({ frontendExtension: { activate(api: FrontendActivationContext) {
      const provider = () => ({ version: 1 as const, root: { kind: 'text' as const, key: 'proof', text: 'Pack surface' } })
      api.editor('demo.editor', { id: 'demo.editor', title: 'Demo editor', provider })
      api.editorBinding('demo.binding', { id: 'demo.binding', editor: 'demo.editor', match: { editorRole: 'demo' } })
      api.panel('demo.panel', 'sidebar.right', provider, 10, 'Demo panel')
    } } }))
    expect([editors, editorBindings, panels].map((values) => values.length)).toEqual([0, 0, 0])
    world.select(true)
    expect([editors, editorBindings, panels].map((values) => values.length)).toEqual([1, 1, 1])
    world.select(false)
    expect([editors, editorBindings, panels].map((values) => values.length)).toEqual([0, 0, 0])
    world.dispose()
  })
})

describe('submission-owned extension world lifetime', () => {
  let app: AppState
  let backend: Extract<Backend, { protocol: 'dinkster' }>
  let tab: Tab
  let oldHost: AppState['extensions']
  let oldWidgets: ReturnType<AppState['widgetRegistryForTab']>
  let disposed: ReturnType<typeof vi.fn>
  const snapshot: EffectiveExtensionSnapshot = { format: 'dinkster.extension-snapshot', version: 1, frontendApi: '1.0.0', extensions: [] }
  const deferred = <T>() => {
    let resolve!: (value: T) => void
    let reject!: (error: Error) => void
    const promise = new Promise<T>((done, fail) => { resolve = done; reject = fail })
    return { promise, resolve, reject }
  }
  const refresh = async (letter: string) => {
    const nodes = JSON.parse(readFileSync(new URL('../../core/fixtures/dinkster-nodes-comfy.json', import.meta.url), 'utf8'))
    vi.spyOn(backend.connection, 'fetchSchemas').mockResolvedValue({
      ...buildDinksterRegistry(backend.id, nodes), extensionSnapshotPair: { digest: `sha256:${letter.repeat(64)}`, snapshot },
    })
    await app.refreshBackendSchemas(backend)
  }
  const accepted = (job = 'held'): Extract<DinksterSubmitResult, { ok: true }> => ({
    ok: true, execution: { connection: backend.id, prompt: asPromptId(job) },
  })
  const missing = (retryWithAssets: Extract<DinksterSubmitResult, { assetsMissing: unknown }>['retryWithAssets']): DinksterSubmitResult => ({
    ok: false, diagnostics: [], assetsMissing: { error: 'assets-missing', assets: [],
      models: [{ name: 'held.safetensors', kind: 'model/checkpoint' }] }, retryWithAssets,
  })
  const expectFrozenWorld = async (job = 'held') => {
    const ref = accepted(job).execution
    expect(app.registryForExecution(ref)?.extensionSnapshotPair?.digest).toBe(digest)
    expect(await app.openExecutionView(ref)).toBe(true)
    expect(app.extensions).toBe(oldHost)
    expect(app.widgetRegistryForTab(app.activeTab()!)).toBe(oldWidgets)
    expect(app.commands.get('demo.command')?.label).toBe('Snapshot A')
    expect(disposed).not.toHaveBeenCalled()
  }

  beforeEach(async () => {
    vi.stubGlobal('location', { protocol: 'http:', host: 'test' })
    app = createWorkflowApp(null)
    backend = app.backends.get()[0]!
    vi.spyOn(backend, 'refreshDiagnostics').mockImplementation(() => {})
    vi.spyOn(backend.connection, 'uploadAsset').mockResolvedValue('blake3:source')
    vi.spyOn(backend.connection.api.models, "planDownload").mockResolvedValue({ name: 'held.safetensors', kind: 'model/checkpoint', status: 'local' })
    vi.spyOn(backend.connection.api.models, "downloads").mockResolvedValue({ instance: 'test', jobs: [] })
    await refresh('a')
    tab = (await openNativeFixture(app))
    app.setTabTarget(tab.id, backend.id)
    oldHost = app.extensions
    oldWidgets = app.widgetRegistryForTab(tab)
    disposed = vi.fn()
    expect(oldHost.register({ id: 'demo', contributions: [{ id: 'demo.command', category: 'command' }] }, (api) => {
      api.command('demo.command', { id: 'demo.command', label: 'Snapshot A', run() {} })
      api.onDispose(disposed)
    })).toEqual([])
  })
  afterEach(() => {
    app.dispose()
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  it.each(['source upload', 'submit response'])('retains compile-time world across a held %s and transfers it to the frozen run', async (phase) => {
    const upload = deferred<string>()
    const response = deferred<DinksterSubmitResult>()
    const uploadStarted = deferred<void>()
    if (phase === 'source upload') vi.spyOn(backend.connection, 'uploadAsset').mockImplementation(() => {
      uploadStarted.resolve()
      return upload.promise
    })
    const submit = vi.spyOn(backend.connection, 'submit').mockReturnValue(response.promise)
    const queued = app.queue(tab)
    if (phase === 'submit response') await vi.waitFor(() => expect(submit).toHaveBeenCalledOnce())
    else {
      await uploadStarted.promise
      expect(submit).not.toHaveBeenCalled()
    }
    await refresh('b')
    expect(disposed).not.toHaveBeenCalled()
    expect(app.widgetRegistryForTab(tab)).not.toBe(oldWidgets)
    upload.resolve('blake3:source')
    response.resolve(accepted())
    await queued
    await expectFrozenWorld()
  })

  it.each(['cancel', 'close tab', 'replace tab', 'deny', 'dispose'])('releases idle consent ownership on %s after queue returns', async (action) => {
    const retry = vi.fn(async (): Promise<DinksterSubmitResult> => ({ ok: false, diagnostics: [] }))
    vi.spyOn(backend.connection, 'submit').mockResolvedValue(missing(retry))
    await app.queue(tab)
    await app.assetConsent.get()!.reviewModel!(0)
    const request = app.assetConsent.get()!
    expect(request).toBeDefined()
    await refresh('b')
    expect(disposed).not.toHaveBeenCalled()
    if (action === 'cancel') app.assetConsent.set(undefined)
    else if (action === 'close tab') app.closeTab(tab.id)
    else if (action === 'replace tab') await app.openDocument(tab.store.doc, 'Replacement')
    else if (action === 'deny') await request.retry!([])
    else app.dispose()
    expect(app.assetConsent.get()).toBeUndefined()
    expect(disposed).toHaveBeenCalledOnce()
    await request.retry!([])
    expect(retry).toHaveBeenCalledTimes(action === 'deny' ? 1 : 0)
  })

  it('stores what a pane-owned widget kind migrates an old stored value to, in one undo step', async () => {
    expect(app.extensions.register({ id: 'pack', contributions: [{ id: 'pack.speed', category: 'widgetKind' }] }, (api) => {
      api.widgetKind('pack.speed', {
        type: 'pack.speed',
        valueSchema: {
          version: 2,
          validate: (value): value is string => value === 'fast' || value === 'slow',
          migrate: (value) => value === 'quick' ? 'fast' : undefined,
        },
        defaultValue: () => 'fast', validate: () => [], defaultView: () => 'pack.speed',
      })
    })).toEqual([])
    expect(app.widgetRegistry.kind('pack.speed')).toBeUndefined()
    const nodes = JSON.parse(readFileSync(new URL('../../core/fixtures/dinkster-nodes-comfy.json', import.meta.url), 'utf8'))
    const speed = (id: string) => ({ kind: 'input', id, type: { kind: 'concrete', types: ['STRING'] }, widget: { type: 'pack.speed' } })
    vi.spyOn(backend.connection, 'fetchSchemas').mockResolvedValue({
      ...buildDinksterRegistry(backend.id, { ...nodes, nodes: { ...nodes.nodes,
        'pack.Speed': { displayName: 'Speed', category: 'test', body: [speed('old'), speed('unknown'), speed('current')] },
      } }),
      extensionSnapshotPair: { digest: `sha256:${'a'.repeat(64)}`, snapshot },
    })
    await app.refreshBackendSchemas(backend)
    expect(await app.openDocument({
      format: 'dinkster-workflow', formatVersion: 1, lineage: 'stored-value-migration', root: 'g0',
      graphs: { g0: { id: 'g0', name: 'root', nextOrdinal: 1, links: {}, nets: {}, reroutes: {}, nodes: {
        n0: { id: 'n0', type: 'pack.Speed', values: { old: 'quick', unknown: 'warp', current: 'slow' } },
      } } },
      view: { graphs: { g0: { nodes: { n0: { position: { x: 0, y: 0 } } } } } },
    }, 'Speed')).toEqual([])
    const speedTab = app.activeTab()!
    app.setTabTarget(speedTab.id, backend.id)
    const values = () => speedTab.store.doc.graphs.g0!.nodes.n0!.values
    await vi.waitFor(() => expect(values()).toEqual({ old: 'fast', unknown: 'warp', current: 'slow' }))
    expect(speedTab.store.undo()).toBe(true)
    expect(values()).toEqual({ old: 'quick', unknown: 'warp', current: 'slow' })
  })

  it('repairs misplaced saved assets in inactive scalar fields without changing valid values, assets or wires', async () => {
    const asset = { digest: `blake3:${'a'.repeat(64)}`, name: 'fixture.mp4', size: 123,
      mediaType: 'video/mp4', virtualPath: 'mounts/input/fixture.mp4' }
    const recorded = buildDinksterRegistry(backend.id, JSON.parse(readFileSync(new URL('../../core/fixtures/recorded-edits-catalog.json', import.meta.url), 'utf8')))
    app.registerSchemas([recorded.resolve('dinkster.image.resize')!, recorded.resolve('dinkster.image.crop')!, {
      type: 'RecoverySource', displayName: 'Source', category: 'test', source: 'v3', isOutputNode: false,
      body: [
        { kind: 'input', id: 'file', type: { kind: 'concrete', name: 'ASSET' }, optional: false,
          widget: { widgetType: 'ASSET', options: {}, default: null } },
        { kind: 'input', id: 'unrecognized', type: { kind: 'concrete', name: 'INT' }, optional: false,
          widget: { widgetType: 'INT', options: {}, default: 7 } },
        { kind: 'input', id: 'flag', hidden: true, type: { kind: 'concrete', name: 'BOOLEAN' }, optional: false,
          widget: { widgetType: 'BOOLEAN', options: {}, default: false } },
        { kind: 'output', id: 'image', type: { kind: 'concrete', name: 'IMAGE' } },
      ],
    }])
    const saved = {
      format: 'dinkster-workflow' as const, formatVersion: 1 as const, lineage: 'saved-asset-recovery', root: 'g0',
      graphs: { g0: { id: 'g0', name: 'root', nextOrdinal: 3, links: {
        wire: { id: 'wire', from: { node: 'source', port: 'image' }, to: { node: 'resize', port: 'input' } },
      }, nets: {}, reroutes: {}, nodes: {
        source: { id: 'source', type: 'RecoverySource', values: { file: asset, unrecognized: { digest: 'not-an-asset' }, flag: asset } },
        resize: { id: 'resize', type: 'dinkster.image.resize', values: {
          to: asset, 'to.width': asset, 'to.height': 832, 'to.fit': asset, 'to.megapixels': 1.5,
        }, dynamic: { to: { selected: 'megapixels' }, 'to.fit': { selected: 'stretch' } } },
        crop: { id: 'crop', type: 'dinkster.image.crop', values: {
          set_by: asset, 'set_by.top': asset, 'set_by.left': 5, rectangle_initialized: asset,
        } },
      } } }, view: { graphs: { g0: { nodes: {} } } },
    }
    const original = JSON.parse(JSON.stringify(saved))
    await app.openDocument(saved, 'Saved asset recovery')
    const recovered = app.activeTab()!
    await app.settleWorkflow(recovered)
    const nodes = () => recovered.store.doc.graphs.g0!.nodes
    await vi.waitFor(() => expect(nodes().resize!.values).toEqual({ 'to.height': 832, 'to.megapixels': 1.5 }))
    expect(nodes().crop!.values).toEqual({ 'set_by.left': 5, rectangle_initialized: asset })
    expect(nodes().source!.values).toEqual({ file: asset, unrecognized: { digest: 'not-an-asset' } })
    expect(recovered.store.doc.graphs.g0!.links).toEqual(saved.graphs.g0.links)
    expect(saved).toEqual(original)
    expect(app.problems.get().some(problem => problem.code === 'upgrade.misplacedAsset')).toBe(true)
    expect(recovered.store.undo()).toBe(true)
    expect(nodes().resize!.values).toEqual(saved.graphs.g0.nodes.resize.values)
    expect(nodes().crop!.values).toEqual(saved.graphs.g0.nodes.crop.values)
    expect(recovered.store.redo()).toBe(true)
    const repaired = JSON.parse(JSON.stringify(recovered.store.doc))
    await app.openDocument(repaired, 'Reopened repair')
    await app.settleWorkflow(app.activeTab()!)
    expect(app.activeTab()!.store.doc.graphs.g0!.nodes.resize!.values).toEqual({ 'to.height': 832, 'to.megapixels': 1.5 })
  })

  it('resolves pane-owned kinds, validators, views, previews and core fallbacks instead of the shell registry', async () => {
    const register = (host: AppState['extensions'], version: number) => {
      expect(host.register({ id: 'widgets', contributions: [
        { id: 'widgets.kind', category: 'widgetKind' }, { id: 'widgets.view', category: 'widgetView' },
        { id: 'widgets.preview', category: 'previewRenderer' },
      ] }, (api) => {
        api.widgetKind('widgets.kind', {
          type: 'widgets.kind', valueSchema: { version: 1, validate: (value): value is number => typeof value === 'number' },
          defaultValue: () => version, defaultView: () => 'widgets.view',
          validate: () => [{ severity: 'warning', origin: 'schema', code: 'widgets.version', message: String(version) }],
        })
        api.widgetView('widgets.view', { id: 'widgets.view', kind: 'widgets.kind', isCompatible: () => true,
          measure: () => ({ rows: version }), drawCompact() {} })
        api.previewRenderer('widgets.preview', { id: 'widgets.preview', mediaKind: version === 1 ? 'image' : 'video',
          canRender: (channel) => channel === 'widgets/preview', drawCompact() {} })
      })).toEqual([])
    }
    register(oldHost, 1)
    const compiled = app.compileTab(tab)
    if (!compiled?.ok) throw new Error('fixture compile failed')
    app.registerRun(tab, accepted().execution, compiled.artifact)
    expect(await app.openExecutionView(accepted().execution)).toBe(true)
    const frozen = app.activeTab()!
    app.activeTabId.set(tab.id)
    await refresh('b')
    register(app.extensions, 2)
    for (const focused of [frozen, tab]) {
      app.activeTabId.set(focused.id)
      for (const [pane, version] of [[frozen, 1], [tab, 2]] as const) {
        const registry = app.widgetRegistryForTab(pane)
        const spec = { widgetType: 'widgets.kind', options: {} }
        expect(registry.kind(spec.widgetType)?.defaultValue(spec)).toBe(version)
        expect(registry.kind(spec.widgetType)?.validate(0, spec)[0]?.message).toBe(String(version))
        expect(registry.viewsFor(spec.widgetType)[0]?.measure(spec).rows).toBe(version)
        expect(registry.previewRendererFor('widgets/preview')?.mediaKind).toBe(version === 1 ? 'image' : 'video')
        expect(registry.kind('INT')).toBeDefined()
      }
      expect(app.widgetRegistry.kind('widgets.kind')).toBeUndefined()
      expect(app.widgetRegistryForTab(undefined)).toBe(app.widgetRegistry)
    }
  })
})
