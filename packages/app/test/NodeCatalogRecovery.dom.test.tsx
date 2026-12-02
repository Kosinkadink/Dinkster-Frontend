import { render } from 'solid-js/web'
import { expect, it, vi } from 'vitest'
import { ProjectRevisionConflictError, type ProjectNeeds } from '@dinkster/client'
import { NodeCatalogRecovery } from '../src/NodeCatalogRecovery.js'
import { createWorkflowApp } from './fixtures/workflow-app.js'

it('withholds unknown recovery facts and retains the answer while a conflicting action rereads them', async () => {
  vi.useFakeTimers()
  const app = createWorkflowApp(null)
  const backend = app.backends.get()[0]!
  let answer!: (value: ProjectNeeds) => void
  vi.spyOn(backend.connection, 'projectNeeds').mockImplementation(() => new Promise((resolve) => { answer = resolve }))
  vi.spyOn(backend.connection, 'getProject').mockResolvedValue({ id: 'default', name: 'Default', created: '2026-12-02', revision: 3, deleted: false })
  vi.spyOn(backend.connection, 'enableAllInstalledProjectPacks').mockRejectedValue(new ProjectRevisionConflictError('Changed'))
  const root = document.createElement('div')
  document.body.append(root)
  const dispose = render(() => <NodeCatalogRecovery app={app} backend={backend} />, root)
  const flush = async () => { for (let i = 0; i < 12; i++) await Promise.resolve() }
  try {
    await flush()
    expect(root.textContent).toBe('')
    await vi.advanceTimersByTimeAsync(199)
    expect(root.textContent).toBe('')
    answer({ canWrite: true, hasInstalledNodes: true, packs: [], extra: [], unknown: [] })
    await flush()
    expect(root.textContent).toContain('No packs are enabled in this project')
    expect(root.textContent).not.toContain('Reading installed packs')
    const action = root.querySelector('button')!
    action.click()
    await flush()
    expect(root.textContent).toContain('No packs are enabled in this project')
    expect(root.querySelector('button')).toBe(action)
    answer({ canWrite: false, hasInstalledNodes: false, packs: [], extra: [], unknown: [] })
    await flush()
    expect(root.textContent).toContain('No node packs are installed')
    expect(root.textContent).not.toContain('No packs are enabled in this project')
    expect(root.querySelector('button')).toBeNull()
  } finally {
    dispose(); app.dispose(); root.remove()
    vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.useRealTimers()
  }
})
