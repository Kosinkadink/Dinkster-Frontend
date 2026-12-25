// @vitest-environment happy-dom

import { render } from 'solid-js/web'
import { createSignal } from 'solid-js'
import { createSignal as createCoreSignal } from '@dinkster/core'
import type { LibraryProject } from '@dinkster/client'
import { afterEach, expect, it, vi } from 'vitest'
import '../src/locale.js'
import { ProjectAccountLink } from '../src/ProjectAccountLink.js'

type AccountClient = Parameters<typeof ProjectAccountLink>[0]['connection']
const row = (name: string): LibraryProject => ({ id: 'film', name, revision: 1,
  uid: '7b42c8d9-2f8b-4ce9-9d87-82fc78a31457', created: '2026-11-18T12:34:56Z', deleted: false, accountProject: null })
const flush = async () => { for (let i = 0; i < 16; i++) await Promise.resolve() }
const button = (label: string) => [...document.querySelectorAll('button')].find((entry) => entry.textContent === label)!

function client(project: LibraryProject): AccountClient {
  return {
    principalGeneration: createCoreSignal(0),
    getProject: async () => project,
    api: { identity: {
      account: async () => ({ available: true, canStartSignIn: true, signInUnavailableReason: null, signedIn: true, profile: null, signIn: 'idle' }),
      accountProjects: async () => ({ issuer: 'https://identity.test', projects: [] }),
      linkAccountProject: async () => { throw new Error('No selection') },
    } },
  }
}

afterEach(() => { document.body.replaceChildren() })

it.each(['choices', 'preflight', 'acknowledgment'] as const)('ignores retired account %s work after the connection changes', async (pendingStage) => {
  const oldProject = row('Retired engine')
  const old = client(oldProject)
  const accountId = '48bb018e-5b17-4e68-bd81-c6412c4bcd72'
  const issuer = 'https://identity.test'
  let release!: () => void
  const pending = new Promise<void>((resolve) => { release = resolve })
  old.api.identity.accountProjects = async () => {
    if (pendingStage === 'choices') await pending
    return { issuer, projects: [{ id: accountId, displayName: 'Retired account choice' }] }
  }
  let preflight = false
  old.getProject = async () => {
    if (preflight && pendingStage === 'preflight') await pending
    return oldProject
  }
  old.api.identity.linkAccountProject = async () => {
    if (pendingStage === 'acknowledgment') await pending
    return { ...oldProject, revision: 2, accountProject: { issuer, id: accountId } }
  }
  const current = client(row('Current engine'))
  const [connection, setConnection] = createSignal(old)
  const saved = vi.fn()
  const dispose = render(() => <ProjectAccountLink connection={connection()} projectId="film" onClose={() => {}} onSaved={saved} />, document.body)
  try {
    await flush()
    if (pendingStage !== 'choices') {
      document.querySelector<HTMLButtonElement>('[role="combobox"]')!.click()
      const option = [...document.querySelectorAll<HTMLElement>('[role="option"]')].find((entry) => entry.textContent === 'Retired account choice')!
      option.click()
      preflight = true
      expect(button('Save').disabled).toBe(false)
      button('Save').click()
      await flush()
    }
    setConnection(current)
    await flush()
    release()
    await flush()
    expect(document.body.textContent).toContain('Current engine')
    expect(document.body.textContent).not.toContain('Retired account choice')
    expect(saved).not.toHaveBeenCalled()
  } finally { dispose() }
})
