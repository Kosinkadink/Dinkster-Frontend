import { render } from 'solid-js/web'
import { createSignal } from 'solid-js'
import { expect, it, vi } from 'vitest'
import type { ConnectionStatus } from '@dinkster/client'
import type { Signal } from '@dinkster/core'
import { RunMachineMenu } from '../src/RunMachineMenu.js'
import { createWorkflowApp } from './fixtures/workflow-app.js'

it('shows only the current preparation-bound local destination when worker enumeration is refused', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => new Response(null, { status: 404 })))
  const app = createWorkflowApp()
  await app.createWorkflow()
  const tab = app.activeTab()!
  const backend = app.addBackend('/api/packs/install/targets/retained', 'Film', false, 'dinkster', 'temporary')!
  app.setTabTarget(tab.id, backend.id)
  const status = { protocol: 1 as const, role: 'home' as const, state: 'ready' as const,
    instance: 'candidate', homeId: 'target-home', selectionEpoch: 3,
    open: { root: '/retained', engine: 'main', installationId: 'environment' } }
  backend.supervisor.set(status)
  ;(backend.connection.status as Signal<ConnectionStatus>).set('connected')
  const refused = { status: 'error' as const, message: 'Access denied' }
  backend.workerCatalog.set(refused)
  const project = { id: 'film', uid: 'film-uid', name: 'Film', root: '/retained',
    generation: backend.connection.principalGeneration.get(), preparationInstance: 'candidate',
    destination: { homeId: 'target-home', selection: '3', principalId: 'alice', ownerId: 'alice',
      environmentId: 'environment', snapshot: '2' } }
  app.machines.bind(tab, backend, project)
  const [canQueue, setCanQueue] = createSignal(true)
  const root = document.createElement('div')
  document.body.append(root)
  const dispose = render(() => <RunMachineMenu app={app} tab={tab} canQueue={canQueue()} />, root)
  const label = () => root.querySelector('[data-testid="run-machine"]')?.textContent
  const available = async () => { await vi.waitFor(() => expect(label()).toBe('Film')) }
  const unavailable = async () => {
    await vi.waitFor(() => expect(label()).toContain('unavailable'))
    expect(root.querySelector('.run-machine-icon')?.getAttribute('data-ready')).toBe('false')
  }
  try {
    await available()
    backend.workerCatalog.set({ status: 'ready', workers: [{ name: 'local', status: 'disconnected', routedNodeTypes: [], deviceQualifiers: [] }] })
    app.backendsTick.update(value => value + 1)
    await unavailable()
    backend.workerCatalog.set(refused)
    app.backendsTick.update(value => value + 1)
    await available()
    for (const changed of [
      { ...status, instance: 'replacement' },
      { ...status, selectionEpoch: 4 },
      { ...status, homeId: 'other-home' },
      { ...status, open: { ...status.open, installationId: 'other-environment' } },
      { ...status, open: { ...status.open, root: '/different' } },
    ]) {
      backend.supervisor.set(changed)
      await unavailable()
      backend.supervisor.set(status)
      await available()
    }
    ;(backend.connection.status as Signal<ConnectionStatus>).set('disconnected')
    await unavailable()
    ;(backend.connection.status as Signal<ConnectionStatus>).set('connected')
    backend.workerCatalog.set(refused)
    app.backendsTick.update(value => value + 1)
    await available()
    setCanQueue(false)
    await unavailable()
    setCanQueue(true)
    await available()
    app.machines.bind(tab, backend, { ...project, name: 'Other project' })
    await vi.waitFor(() => expect(label()).toBe('Film / Other project'))
    const { preparationInstance: _preparationInstance, ...ordinaryProject } = project
    app.machines.bind(tab, backend, ordinaryProject)
    await unavailable()
    app.machines.bind(tab, backend, project)
    app.machines.choose(tab, backend, 'missing-worker')
    await unavailable()
    app.machines.choose(tab, backend, 'local')
    await available()
    const plan = vi.spyOn(app.machines, 'plan').mockReturnValue({ worker: 'local',
      overrides: new Map([['missing', { worker: 'missing-override', title: 'Node', definition: 'definition' }]]) })
    app.machines.changed.update(value => value + 1)
    await unavailable()
    plan.mockRestore()
    app.machines.unavailable.set(tab.id, 'Removed target')
    app.machines.changed.update(value => value + 1)
    await unavailable()
    app.machines.unavailable.delete(tab.id)
    app.machines.bind(tab, backend, { ...project, generation: project.generation + 1 })
    await unavailable()
  } finally {
    dispose()
    app.dispose()
    root.remove()
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  }
})
