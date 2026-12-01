import { prepareWorkflowApp } from './fixtures/workflow-app.js'
// @vitest-environment happy-dom

import {
  asConnectionId,
  asGraphDefId,
  asLineageId,
  asNodeId,
  asPromptId,
  type NodeSchema,
  type Signal,
  type WorkflowDocument,
} from '@dinkster/core'
import { render } from 'solid-js/web'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AppState } from '../src/app-state.js'
import { SharedWorkerDocumentAuthority, type WorkerPortLike } from '../src/shared-worker-authority.js'
import type { SharedWorkerPortFactory } from '../src/shared-worker-connection.js'
import { SharedWorkerTabAuthority } from '../src/workspace-worker-authority.js'
import type { WorkspaceWorkerPortFactory } from '../src/workspace-worker-connection.js'
import { WorkflowQueueControl } from '../src/WorkflowQueueControl.js'
import { WidgetEditor, type WidgetEditorState } from '../src/WidgetEditor.js'
import { createAssetFieldImports } from '../src/asset-field-imports.js'

class MemoryPort implements WorkerPortLike {
  peer: MemoryPort | undefined
  paused = false
  readonly queued: unknown[] = []
  private readonly listeners = new Set<(event: MessageEvent<unknown>) => void>()

  postMessage(message: unknown): void {
    const data = structuredClone(message)
    queueMicrotask(() => {
      if (this.peer?.paused) {
        this.peer.queued.push(data)
        return
      }
      for (const listener of this.peer?.listeners ?? []) listener({ data } as MessageEvent<unknown>)
    })
  }

  addEventListener(_type: 'message', listener: (event: MessageEvent<unknown>) => void): void {
    this.listeners.add(listener)
  }

  release(): void {
    this.paused = false
    for (const data of this.queued.splice(0)) {
      for (const listener of this.listeners) listener({ data } as MessageEvent<unknown>)
    }
  }

  reject(id: number, message: string): void {
    for (const listener of this.listeners) {
      listener({ data: { kind: 'error', id, message } } as MessageEvent<unknown>)
    }
  }
}

const connect = (authority: { connect(port: WorkerPortLike): void }): MemoryPort => {
  const renderer = new MemoryPort()
  const worker = new MemoryPort()
  renderer.peer = worker
  worker.peer = renderer
  authority.connect(worker)
  return renderer
}

const outputSchema: NodeSchema = {
  type: 'QueueOutput',
  displayName: 'Queue output',
  category: 'test',
  source: 'v3',
  isOutputNode: true,
  body: [],
}

const workflow = (): WorkflowDocument => ({
  format: 'dinkster-workflow',
  formatVersion: 1,
  lineage: asLineageId('workspace-queue-promotion'),
  root: asGraphDefId('g0'),
  graphs: {
    g0: {
      id: asGraphDefId('g0'),
      name: 'root',
      nodes: { output: { id: asNodeId('output'), type: outputSchema.type, values: {} } },
      links: {},
      nets: {},
      reroutes: {},
      nextOrdinal: 2,
    },
  },
  view: { graphs: {} },
})

beforeEach(() => localStorage.clear())

afterEach(() => {
  document.body.replaceChildren()
  localStorage.clear()
  vi.restoreAllMocks()
})

const workspaceApp = async (startSharedWorkspace = true): Promise<{
  readonly app: AppState
  readonly promotionPorts: MemoryPort[]
  pausePromotions(): void
  enableAuthority(): Promise<void>
}> => {
  const app = prepareWorkflowApp(new AppState())
  const schemas = new Map([[outputSchema.type, outputSchema]])
  app.registry.set({
    connection: asConnectionId('local'),
    schemas,
    diagnostics: [],
    resolve: (type) => schemas.get(type),
    hash: 'workspace-queue-test',
  })

  const documentAuthority = new SharedWorkerDocumentAuthority()
  const promotionPorts: MemoryPort[] = []
  let pausePromotion = false
  const documentFactory: SharedWorkerPortFactory = () => {
    const port = connect(documentAuthority)
    port.paused = pausePromotion
    if (pausePromotion) promotionPorts.push(port)
    return port
  }
  const tabAuthority = new SharedWorkerTabAuthority()
  const workspaceFactory: WorkspaceWorkerPortFactory = () => connect(tabAuthority)
  const enableAuthority = () => app.enableWorkspaceAuthority(documentFactory, workspaceFactory)
  if (startSharedWorkspace) await enableAuthority()
  return {
    app,
    promotionPorts,
    pausePromotions: () => { pausePromotion = true },
    enableAuthority,
  }
}

describe('workspace promotion queueing', () => {
  it.each(['promoted', 'edited', 'reopened'] as const)('keeps a file import only in its unchanged continuing session: %s', async (action) => {
    const { app, enableAuthority } = await workspaceApp(false)
    const spec = { widgetType: 'ASSET', kind: 'file/binary', options: { accept: ['application/octet-stream'] } }
    const schema: NodeSchema = { ...outputSchema, body: [{ kind: 'input', id: 'asset', optional: true,
      type: { kind: 'concrete', name: 'ASSET' }, widget: spec,
    }] }
    app.registry.set({ ...app.registry.get()!, schemas: new Map([[schema.type, schema]]), resolve: () => schema })
    const doc = workflow()
    expect(await app.openDocument(doc, 'File import')).toEqual([])
    const local = app.activeTab()!
    vi.spyOn(app.connection, 'listMounts').mockResolvedValue([])
    vi.spyOn(app.connection, 'fetchMountSettings').mockResolvedValue({ mounts: [], mountChangesAllowed: false })
    const imported = { digest: `blake3:${'c'.repeat(64)}`, name: 'chosen.bin', size: 3,
      mediaType: 'application/octet-stream', virtualPath: 'mounts/imports/chosen.bin' }
    let finish!: (asset: typeof imported) => void
    vi.spyOn(app.connection, 'uploadNamedAsset').mockImplementation(() => new Promise((resolve) => { finish = resolve }))
    const ed: WidgetEditorState = { tab: local, graphId: 'g0',
      target: { kind: 'input', nodeId: 'output', valueKey: 'asset' }, label: 'File', spec,
      declaredType: { kind: 'concrete', name: 'ASSET' }, initial: null, multiline: false,
      rect: { x: 0, y: 0, width: 180, height: 24 },
      inRow: { look: 'original', nodeTop: 0, nodeBottom: 100, storedAtOpen: null },
    }
    const imports = createAssetFieldImports(app, (editor) => editor.tab === app.activeTab())
    const pending = imports.start(ed, new File(['abc'], 'chosen.bin', { type: imported.mediaType }))
    try {
      await vi.waitFor(() => expect(finish).toBeDefined())
      await enableAuthority()
      const promoted = app.activeTab()!
      expect(promoted).not.toBe(local)
      if (action === 'edited') expect((await app.dispatchEditTo(promoted, { command: 'node.setValue', params: {
        graphId: 'g0', nodeId: 'output', inputId: 'asset', value: { ...imported, name: 'other.bin' },
      } })).ok).toBe(true)
      if (action === 'reopened') {
        app.closeTab(promoted.id)
        expect(await app.openDocument(doc, 'Reopened file')).toEqual([])
      }
      finish(imported)
      await pending
      expect(app.activeTab()!.store.doc.graphs.g0!.nodes.output!.values.asset)
        .toEqual(action === 'promoted' ? imported : action === 'edited' ? { ...imported, name: 'other.bin' } : undefined)
    } finally { imports.dispose(); app.dispose() }
  })

  it.each(['promoted', 'edited', 'reopened'] as const)('applies a staged asset only to its unchanged continuation: %s', async (action) => {
    const { app, enableAuthority } = await workspaceApp(false)
    const status = app.connection.status as Signal<ReturnType<typeof app.connection.status.get>>
    status.set('connected')
    const schema: NodeSchema = { ...outputSchema, body: [{ kind: 'input', id: 'asset', optional: false,
      type: { kind: 'concrete', name: 'ASSET' },
      widget: { widgetType: 'ASSET', kind: 'file/binary', options: { accept: ['application/x-safetensors'] } },
    }] }
    app.registry.set({ ...app.registry.get()!, schemas: new Map([[schema.type, schema]]), resolve: () => schema })
    const doc = workflow()
    expect(await app.openDocument(doc, 'Asset selection')).toEqual([])
    const local = app.activeTab()!
    const ref = { digest: `blake3:${'c'.repeat(64)}`, name: 'chosen.safetensors', size: 12,
      mediaType: 'application/x-safetensors', virtualPath: 'mounts/imports/chosen.safetensors' }
    vi.spyOn(app.connection, 'listMounts').mockResolvedValue([{ id: 'imports', mode: 'read', state: 'ready', kind: 'file/binary' }])
    vi.spyOn(app.connection, 'listMountEntries').mockResolvedValue({ entries: [{ ...ref, kind: 'file/binary' }] })
    vi.spyOn(app.connection, 'fetchAssetLocations').mockResolvedValue([])
    const ed: WidgetEditorState = { tab: local, graphId: 'g0',
      target: { kind: 'input', nodeId: 'output', valueKey: 'asset' }, label: 'File',
      spec: { widgetType: 'ASSET', kind: 'file/binary', options: { accept: ['application/x-safetensors'] } },
      declaredType: { kind: 'concrete', name: 'ASSET' }, initial: null, multiline: false,
      rect: { x: 0, y: 0, width: 180, height: 24 },
    }
    const root = document.createElement('div'); document.body.append(root)
    const close = vi.fn()
    const unmount = render(() => <WidgetEditor app={app} ed={ed}
      viewport={() => ({ x: 0, y: 0, scale: 1 })} onClose={close} />, root)
    try {
      await vi.waitFor(() => expect(root.querySelectorAll('[data-testid="collection-entry"]')).toHaveLength(1))
      root.querySelector<HTMLElement>('[data-testid="collection-entry"]')!.click()
      await vi.waitFor(() => expect(root.querySelector('[data-testid="asset-selection-summary"]')?.textContent).toContain(ref.name))
      await enableAuthority()
      await vi.waitFor(() => expect(app.activeTab()).not.toBe(local))
      ed.tab = app.activeTab()!
      if (action === 'edited') await app.dispatchTo(ed.tab, { command: 'node.setValue', params: {
        graphId: 'g0', nodeId: 'output', inputId: 'asset', value: null,
      } })
      if (action === 'reopened') {
        app.closeTab(ed.tab.id)
        expect(await app.openDocument(doc, 'Reopened selection')).toEqual([])
        ed.tab = app.activeTab()!
      }
      root.querySelector<HTMLButtonElement>('[data-testid="asset-apply"]')!.click()
      if (action === 'promoted') {
        await vi.waitFor(() => expect(ed.tab.store.doc.graphs.g0!.nodes.output!.values.asset).toEqual(ref))
        await vi.waitFor(() => expect(close).toHaveBeenCalledOnce())
      } else {
        expect(root.querySelector('[data-testid="asset-error"]')?.textContent).toContain('The edit was not accepted.')
        expect(ed.tab.store.doc.graphs.g0!.nodes.output!.values.asset).not.toEqual(ref)
        expect(close).not.toHaveBeenCalled()
      }
    } finally { unmount(); app.dispose() }
  })

  it.each(['promoted', 'closed', 'replaced'] as const)('preserves only a continuing session when %s during source upload', async (action) => {
    const { app, enableAuthority } = await workspaceApp(false)
    await app.openDocument(workflow(), 'Late shared workspace')
    const local = app.activeTab()!
    vi.spyOn(app.connection, 'uploadAsset').mockImplementationOnce(async () => {
      if (action === 'promoted') await enableAuthority()
      else if (action === 'closed') app.closeTab(local.id)
      else await app.openDocument(workflow(), 'Independent replacement')
      return `blake3:${'1'.repeat(64)}`
    })
    const ref = { connection: app.connection.id, prompt: asPromptId('late-promotion') }
    vi.spyOn(app.connection, 'submit').mockResolvedValue({ ok: true, execution: ref })

    try {
      await app.queue(local)
      if (action === 'promoted') {
        const promoted = app.activeTab()!
        expect(promoted).not.toBe(local)
        expect('status' in promoted.store).toBe(true)
        expect(app.executionsForTab(promoted).map((execution) => execution.ref)).toEqual([ref])
      } else {
        expect([...app.store.executions.get().values()]).toEqual([])
        expect(app.tabs.get()).not.toContain(local)
      }
      expect(app.problems.get().filter((problem) => problem.severity === 'error')).toEqual([])
    } finally {
      app.dispose()
    }
  })

  it('preserves an actual Queue control action until the replacement store is live', async () => {
    const { app, promotionPorts, pausePromotions } = await workspaceApp()
    pausePromotions()
    await app.openDocument(workflow(), 'Workspace queue')
    const tab = app.activeTab()!
    const submit = vi.spyOn(app.connection, 'submit').mockResolvedValue({ ok: false, diagnostics: [] })
    await vi.waitFor(() => expect(promotionPorts).toHaveLength(1))

    let queueing: Promise<void> | undefined
    const root = document.createElement('div')
    document.body.append(root)
    const dispose = render(() => (
      <WorkflowQueueControl
        owner={{ id: tab.id, title: tab.title, lineage: tab.store.doc.lineage }}
        executions={[]}
        canQueue={true}
        onQueue={() => { queueing = app.queue(tab) }}
        onOpenExecution={() => {}}
      />
    ), root)

    root.querySelector<HTMLButtonElement>('[data-testid="queue-button"]')!.click()
    await Promise.resolve()
    expect(submit).not.toHaveBeenCalled()

    for (const port of promotionPorts) port.release()
    await queueing

    expect(submit).toHaveBeenCalledOnce()
    const promoted = app.activeTab()!
    expect(promoted.id).toBe(tab.id)
    expect(promoted).not.toBe(tab)
    expect('status' in promoted.store).toBe(true)

    dispose()
    app.dispose()
  })

  it('does not retarget an accepted request to an independently replaced same-lineage document', async () => {
    const { app, promotionPorts, pausePromotions } = await workspaceApp()
    pausePromotions()
    await app.openDocument(workflow(), 'Original workspace queue')
    const original = app.activeTab()!
    const submit = vi.spyOn(app.connection, 'submit').mockResolvedValue({ ok: false, diagnostics: [] })
    await vi.waitFor(() => expect(promotionPorts).toHaveLength(1))
    const queueing = app.queue(original)
    await vi.waitFor(() => {
      expect(promotionPorts[0]!.paused).toBe(true)
      expect(promotionPorts[0]!.queued.length).toBeGreaterThan(0)
    })

    const initial = workflow()
    const replacement: WorkflowDocument = {
      ...initial,
      graphs: { ...initial.graphs, g0: { ...initial.graphs.g0!, name: 'replacement' } },
    }
    expect(await app.openDocument(replacement, 'Replacement workspace queue')).toEqual([])
    await vi.waitFor(() => expect(promotionPorts).toHaveLength(2))
    promotionPorts[1]!.release()
    await vi.waitFor(() => {
      const active = app.activeTab()!
      expect('status' in active.store).toBe(true)
      expect(active.store.doc.graphs.g0!.name).toBe('replacement')
    })
    promotionPorts[0]!.release()
    await queueing

    expect(submit).not.toHaveBeenCalled()
    app.dispose()
  })

  it('drops an accepted request when its exact document closes during promotion', async () => {
    const { app, promotionPorts, pausePromotions } = await workspaceApp()
    pausePromotions()
    await app.openDocument(workflow(), 'Closing workspace queue')
    const tab = app.activeTab()!
    const submit = vi.spyOn(app.connection, 'submit').mockResolvedValue({ ok: false, diagnostics: [] })
    await vi.waitFor(() => expect(promotionPorts).toHaveLength(1))
    const queueing = app.queue(tab)

    app.closeTab(tab.id)
    promotionPorts[0]!.release()
    await queueing

    expect(submit).not.toHaveBeenCalled()
    app.dispose()
  })

  it('queues against the still-live local document when promotion fails', async () => {
    const { app, promotionPorts, pausePromotions } = await workspaceApp()
    pausePromotions()
    await app.openDocument(workflow(), 'Failed workspace promotion')
    const tab = app.activeTab()!
    const submit = vi.spyOn(app.connection, 'submit').mockResolvedValue({ ok: false, diagnostics: [] })
    await vi.waitFor(() => expect(promotionPorts).toHaveLength(1))
    const queueing = app.queue(tab)

    promotionPorts[0]!.reject(1, 'controlled promotion failure')
    await queueing

    expect(submit).toHaveBeenCalledOnce()
    expect(app.activeTab()).toBe(tab)
    expect('status' in tab.store).toBe(false)
    promotionPorts[0]!.release()
    app.dispose()
  })
})
