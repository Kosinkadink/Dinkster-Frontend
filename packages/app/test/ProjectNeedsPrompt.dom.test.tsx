import { render } from 'solid-js/web'
import { afterEach, expect, it, vi } from 'vitest'
import { ProjectNeedsPrompt } from '../src/ProjectNeedsPrompt.js'
import type { AppState, ProjectNeedsReview } from '../src/app-state.js'

let dispose: (() => void) | undefined
afterEach(() => {
  dispose?.()
  delete window.dinksterDesktop
  window.history.replaceState(null, '', '/')
  document.body.replaceChildren()
})

it.each(['browser', 'remote', 'other-project'] as const)('keeps %s installation review read-only', async (mode) => {
  window.history.replaceState(null, '', '/?dinksterProject=studio')
  if (mode !== 'browser') Object.assign(window, { dinksterDesktop: { fileCapabilities: async () => ({ nativeFolderChoice: true, reveal: true }) } })
  const review = {
    project: { id: mode === 'other-project' ? 'other' : 'studio', name: 'Studio' },
    backend: { baseUrl: mode === 'remote' ? 'https://engine.example' : '' },
    changes: [{ pack: 'image-tools', version: '1.2.0' }], enable: ['color-grade'], errors: [], unknownWorkflows: [], needs: { unknown: [], installed: [{ pack: 'color-grade', version: '1.0' }] },
  } as unknown as ProjectNeedsReview
  const prepare = vi.fn(async (_review, _signal, _progress, scope) => ({
    installation: { review: 'Retained software review', expiresInSeconds: 900, commands: ['review only'] },
    expiresAt: performance.now() + 900_000, affectedProjects: [{ name: 'Other project' }], scope,
  }))
  let installations = 0
  const app = { projectNeeds: { reviewProjectPackInstallation: prepare, applyReviewedProjectPacks: async () => {
    installations++
  }, projectPackInstallations: new Map(), projectNeedsReview: { get: () => review } } } as unknown as AppState
  const root = document.createElement('div')
  document.body.append(root)
  dispose = render(() => <ProjectNeedsPrompt app={app} review={review} />, root)
  const button = () => [...root.querySelectorAll('button')].find((item) => item.textContent === 'Review installation')!
  const select = root.querySelector<HTMLButtonElement>('[role="combobox"]')
  expect(select).toBeNull()
  expect(button().disabled).toBe(false)
  button().click()
  await vi.waitFor(() => expect(root.textContent).toContain('Retained software review'))
  expect(prepare.mock.calls[0]?.[3]).toBeUndefined()
  expect(root.textContent).not.toContain('Confirm installation')
  expect(installations).toBe(0)
})
