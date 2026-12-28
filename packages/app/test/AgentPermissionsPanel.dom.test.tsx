// @vitest-environment happy-dom

import { render } from 'solid-js/web'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { asConnectionId, createSignal, registerCatalog, setLocale } from '@dinkster/core'
import { DinksterConnection, RequestFailure, type Delegation, type PrincipalSummary } from '@dinkster/client'
import { AgentPermissionsPanel } from '../src/AgentPermissionsPanel.js'

const flush = async (): Promise<void> => { await Promise.resolve(); await Promise.resolve(); await Promise.resolve() }
const agent = (overrides: Partial<PrincipalSummary> = {}): PrincipalSummary => ({
  principalId: 'agent-one',
  kind: 'agent',
  categories: { edit: true, execute: false, future: true },
  ...overrides,
})

function mount(fetchPrincipals: () => Promise<readonly PrincipalSummary[]>, updatePrincipalPermissions = vi.fn(async (_id: string, changes: Readonly<Record<string, boolean>>) => ({ ...agent().categories, ...changes }))) {
  const connection = {
    principalGeneration: createSignal(0),
    fetchPrincipals: vi.fn(fetchPrincipals), updatePrincipalPermissions,
    mintDelegation: vi.fn(async () => ({ token: 'test-delegation', id: 'd1', expiresAt: 123 })),
    fetchDelegations: vi.fn(async (): Promise<readonly Delegation[]> => []),
    revokeDelegation: vi.fn(async () => {}),
  }
  const root = document.createElement('div')
  document.body.append(root)
  const client = {
    principalGeneration: connection.principalGeneration,
    api: { identity: {
      principals: connection.fetchPrincipals,
      permissions: connection.updatePrincipalPermissions,
      createDelegation: connection.mintDelegation,
      delegations: connection.fetchDelegations,
      revokeDelegation: connection.revokeDelegation,
    } },
  }
  const unmount = render(() => <AgentPermissionsPanel connection={client} backendLabel="Local" />, root)
  return { connection, root, unmount }
}

afterEach(() => {
  setLocale('en')
  document.body.replaceChildren()
  vi.restoreAllMocks()
})

describe('AgentPermissionsPanel', () => {
  it('ignores clipboard completion and failure after its principal or token changes', async () => {
    const self = agent({ principalId: 'user-one', kind: 'human', self: true, scopes: ['shared'] })
    const { root, connection, unmount } = mount(async () => [self])
    const button = (text: string) => [...root.querySelectorAll<HTMLButtonElement>('button')].find((item) => item.textContent === text)!
    try {
      await vi.waitFor(() => expect(button('Create delegation')).toBeDefined())
      for (const replacePrincipal of [false, true]) {
        for (const failCopy of [false, true]) {
          button('Create delegation').click()
          await vi.waitFor(() => expect(button('Copy delegation token')).toBeDefined())
          await vi.waitFor(() => expect(button('Create delegation')).toBeDefined())
          let resolve!: () => void
          let reject!: (error: Error) => void
          vi.spyOn(navigator.clipboard, 'writeText').mockImplementationOnce(() => new Promise<void>((done, fail) => { resolve = done; reject = fail }))
          button('Copy delegation token').click()
          if (replacePrincipal) {
            connection.principalGeneration.set(connection.principalGeneration.get() + 1)
            await vi.waitFor(() => expect(button('Create delegation')).toBeDefined())
          }
          const replacement = replacePrincipal ? 'test-delegation' : `replacement-${failCopy}`
          connection.mintDelegation.mockResolvedValueOnce({ token: replacement, id: 'next', expiresAt: 456 })
          button('Create delegation').click()
          await vi.waitFor(() => expect(button('Copy delegation token')).toBeDefined())
          if (failCopy) reject(new Error('clipboard failed'))
          else resolve()
          await flush()
          expect(button('Copy delegation token')).toBeDefined()
          expect(root.textContent).not.toContain('Clipboard unavailable.')
          const write = vi.spyOn(navigator.clipboard, 'writeText').mockResolvedValueOnce()
          button('Copy delegation token').click()
          expect(write).toHaveBeenLastCalledWith(replacement)
          await vi.waitFor(() => expect(button('Copy delegation token')).toBeUndefined())
          vi.restoreAllMocks()
        }
      }
    } finally { unmount() }
  })

  it('publishes known permissions before delegations and retains drafts through failed rereads without publishing an old principal', async () => {
    let answer!: (value: readonly Delegation[]) => void
    let fail!: (error: Error) => void
    const self = agent({ principalId: 'user-one', kind: 'human', self: true, scopes: ['shared'] })
    const { root, connection, unmount } = mount(async () => [self])
    connection.fetchDelegations.mockImplementation(() => new Promise((resolve, reject) => { answer = resolve; fail = reject }))
    const button = (text: string) => [...root.querySelectorAll<HTMLButtonElement>('button')].find((item) => item.textContent === text)!
    try {
      await flush()
      expect(root.querySelector('[data-testid="connect-agent"]')).not.toBeNull()
      fail(new Error('unreachable'))
      await vi.waitFor(() => expect(root.textContent).toContain('Could not load agent permissions'))
      expect(root.querySelector('[data-testid="connect-agent"]')).not.toBeNull()
      button('Retry').click()
      await flush()
      const delegation: Delegation = { id: 'first', displayName: 'Known delegation', kind: 'agent', scope: 'shared', sessionId: null }
      answer([delegation])
      await vi.waitFor(() => expect(root.textContent).toContain('Known delegation'))
      const initial = root.querySelector('section')!.textContent
      await flush()
      expect(root.querySelector('section')!.textContent).toBe(initial)
      const name = root.querySelector<HTMLInputElement>('#delegate-name')!
      name.value = 'Keep my draft'
      name.dispatchEvent(new InputEvent('input', { bubbles: true }))
      name.focus()
      let finishPermission!: (categories: Readonly<Record<string, boolean>>) => void
      connection.updatePrincipalPermissions.mockImplementationOnce(() => new Promise((resolve) => { finishPermission = resolve }))
      root.querySelector<HTMLButtonElement>('[data-category="execute"]')!.click()
      await flush()
      button('Create delegation').click()
      await flush()
      answer([delegation])
      await vi.waitFor(() => expect(button('Create delegation')).toBeDefined())
      expect(root.querySelector('[data-category="execute"]')?.getAttribute('aria-checked')).toBe('true')
      finishPermission({ edit: true, execute: true })
      await flush()
      expect(root.querySelector('[data-category="execute"]')?.getAttribute('aria-checked')).toBe('true')
      button('Create delegation').click()
      await flush()
      fail(new Error('unreachable'))
      await vi.waitFor(() => expect(root.textContent).toContain('Could not refresh'))
      expect(root.textContent).toContain('Known delegation')
      expect(root.querySelector('#delegate-name')).toBe(name)
      expect(name.value).toBe('Keep my draft')
      expect(document.activeElement).toBe(name)
      root.querySelector<HTMLButtonElement>('[aria-label="Retry"]')!.click()
      await flush()
      const oldAnswer = answer
      connection.fetchPrincipals.mockResolvedValue([agent({ principalId: 'new-agent', categories: { execute: true } })])
      connection.principalGeneration.set(1)
      await vi.waitFor(() => expect(root.textContent).toContain('new-agent'))
      oldAnswer([{ ...delegation, displayName: 'Old private delegation' }])
      await flush()
      expect(root.textContent).not.toContain('Old private delegation')
      expect(root.textContent).not.toContain('Known delegation')
      expect(root.querySelector('#delegate-name')).toBeNull()
      connection.updatePrincipalPermissions.mockImplementationOnce(() => new Promise((resolve) => { finishPermission = resolve }))
      root.querySelector<HTMLButtonElement>('[data-category="execute"]')!.click()
      await flush()
      root.querySelector<HTMLButtonElement>('[data-category="execute"]')!.click()
      connection.fetchPrincipals.mockResolvedValue([agent({ principalId: 'new-agent', categories: { execute: false } })])
      connection.principalGeneration.set(2)
      await vi.waitFor(() => expect(root.querySelector('[data-category="execute"]')?.getAttribute('aria-checked')).toBe('false'))
      finishPermission({ execute: true })
      await flush()
      expect(root.querySelector('[data-category="execute"]')?.getAttribute('aria-checked')).toBe('false')
      for (const status of [401, 403, 503]) {
        connection.fetchPrincipals.mockRejectedValueOnce(new RequestFailure('GET', '/api/principals', status))
        connection.principalGeneration.set(status)
        await flush()
        await vi.waitFor(() => expect(root.textContent).toContain(status === 503
          ? 'Could not load agent permissions' : 'You do not have access to agent permissions'))
        expect(button('Retry') !== undefined).toBe(status === 503)
        expect(root.querySelector('[data-testid="agent-permissions"]')).toBeNull()
      }
    } finally { unmount() }
  })

  it('updates mounted labels without translating principal data or changing the mint request', async () => {
    registerCatalog('de-DE', {
      'agentPermissions.aria.panel': '[Rechte: {backend}]',
      'agentPermissions.category.edit': '[Dokumente bearbeiten]',
      'agentPermissions.aria.category': '[{principal}: {category}]',
      'agentPermissions.mint': '[Delegation erstellen]',
      'agentPermissions.name': '[Agentenname]',
      'agentPermissions.title': '[Agentenrechte]',
    })
    const { root, connection } = mount(async () => [agent({ principalId: 'user-one', kind: 'human', self: true, scopes: ['shared'] })])
    await flush()
    expect(root.querySelector('h3')?.textContent).toBe('Agent permissions')
    setLocale('de-DE')
    expect(root.querySelector('h3')?.textContent).toBe('[Agentenrechte]')
    expect(root.querySelector('section')?.getAttribute('aria-label')).toBe('[Rechte: Local]')
    expect(root.querySelector('[data-category="edit"]')?.getAttribute('aria-label')).toBe('[All your agents: [Dokumente bearbeiten]]')
    expect(root.querySelector('label[for="delegate-name"]')?.textContent).toBe('[Agentenname]')
    expect(root.querySelector<HTMLInputElement>('#delegate-name')?.value).toBe('My agent')
    expect(root.textContent).toContain('Run jobs')
    expect(root.textContent).toContain('future')
    const mint = [...root.querySelectorAll<HTMLButtonElement>('button')].find((button) => button.textContent === '[Delegation erstellen]')!
    mint.click()
    await flush()
    expect(connection.mintDelegation).toHaveBeenCalledWith({ scope: 'shared', displayName: 'My agent' })
  })

  it('keeps auth-off toggles visible through the real principal decoder without requesting a delegation', async () => {
    const fetchFn = vi.fn(async (url: string) => new Response(JSON.stringify(
      url.endsWith('/api/principals')
        ? [{ principalId: 'local', kind: 'human', local: true, self: true, scopes: ['local'], categories: { edit: true } }]
        : { error: 'authenticated-human-session-required' },
    ), { status: url.endsWith('/api/principals') ? 200 : 403 }))
    const connection = new DinksterConnection({ id: asConnectionId('native'), baseUrl: '', clientId: 'human', fetchFn })
    const root = document.createElement('div')
    document.body.append(root)
    const unmount = render(() => <AgentPermissionsPanel connection={connection} backendLabel="Local" />, root)
    try {
      await vi.waitFor(() => expect(root.querySelector('[data-testid="agent-permission-toggle"]')).not.toBeNull())
      expect(root.querySelector('[data-testid="connect-agent"]')).toBeNull()
      expect(fetchFn.mock.calls.map(([url]) => url)).toEqual(['/api/principals'])
    } finally { unmount(); connection.disconnect() }
  })

  it.each([undefined, 123])('lets a JWT user mint and revoke a delegation with optional expiry (%s)', async (expiresAt) => {
    const { root, connection } = mount(async () => [agent({ principalId: 'user-one', kind: 'human', self: true, scopes: ['shared'] })])
    await flush()
    expect(root.querySelector('[data-testid="connect-agent"]')).not.toBeNull()
    const delegation: Delegation = { id: 'd1', displayName: 'My agent', kind: 'agent', scope: 'shared', sessionId: null, ...(expiresAt !== undefined && { expiresAt }) }
    connection.fetchDelegations.mockResolvedValue([delegation])
    const button = (text: string) => [...root.querySelectorAll<HTMLButtonElement>('button')].find((item) => item.textContent === text)!
    button('Create delegation').click()
    await vi.waitFor(() => expect(root.querySelectorAll('[data-testid="delegation"]')).toHaveLength(1))
    expect(connection.mintDelegation).toHaveBeenCalledWith({ scope: 'shared', displayName: 'My agent' })
    expect(root.textContent).not.toContain('test-delegation')
    expect(root.querySelectorAll('[data-testid="delegation"]')).toHaveLength(1)
    const row = root.querySelector('[data-testid="delegation"]')!
    expect(row.textContent).toContain('Active while you are signed in')
    expect(row.textContent?.includes('expires')).toBe(expiresAt !== undefined)
    expect(row.textContent).not.toContain('Invalid Date')
    const copy = vi.spyOn(navigator.clipboard, 'writeText').mockResolvedValue()
    button('Copy delegation token').click()
    await flush()
    expect(copy).toHaveBeenCalledWith('test-delegation')
    connection.fetchDelegations.mockResolvedValue([])
    button('Revoke').click()
    await vi.waitFor(() => expect(root.querySelectorAll('[data-testid="delegation"]')).toHaveLength(0))
    expect(connection.revokeDelegation).toHaveBeenCalledWith('d1')
    expect(root.querySelectorAll('[data-testid="delegation"]')).toHaveLength(0)
    root.querySelector<HTMLButtonElement>('[data-category="execute"]')!.click()
    await flush()
    expect(connection.updatePrincipalPermissions).toHaveBeenCalledWith('user-one', { execute: true })
  })

  it('renders agent rows in category order, names each agent and the signed-in person\'s defaults, and excludes other humans', async () => {
    const { root } = mount(async () => [
      agent({ categories: { future: true, queue: false, edit: true, read: false } }),
      agent({ principalId: 'human-one', kind: 'human', categories: { edit: true } }),
      agent({ principalId: 'local', kind: 'human', local: true, self: true, categories: { read: true } }),
      agent({ principalId: 'agent:d1', ownerId: 'local', displayName: 'Research bot' }),
      agent({ principalId: 'agent:local', ownerId: 'local', local: true }),
    ])
    await flush()

    expect(root.querySelector('[data-testid="agent-permissions"]')).not.toBeNull()
    const identities = [...root.querySelectorAll('[data-testid="agent-permissions-row"] .agent-permissions-identity')].map((item) => item.textContent)
    expect(identities).toEqual(['agent-oneagent', 'All your agents', 'Research botagent', 'Built-in agentagent'])
    expect(root.textContent).not.toContain('human-one')
    expect([...root.querySelectorAll('[data-testid="agent-permissions-row"]')[0]!.querySelectorAll('[data-testid="agent-permission-toggle"]')].map((item) => item.getAttribute('data-category'))).toEqual(['edit', 'read', 'queue', 'future'])
    expect(root.textContent).toContain('Edit documents')
    expect(root.textContent).toContain('future')
    // Worded once per action, including a person-only route the frontend never calls.
    expect([...root.querySelectorAll('[data-testid="agent-permissions-person-only"] li')].map((item) => item.textContent)).toEqual([
      'Sign in to or out of your account', 'Save or delete secrets', 'Manage Home access or use remote projects', 'Trust a machine or stop trusting it',
      'Sign in to Hugging Face or change its token', 'Call a pack function from a button', 'Review and confirm pack installation', 'Answer security questions',
    ])
  })

  it('keeps permission toggles usable during saves and stores the last category choices', async () => {
    let finish!: () => void
    const held = new Promise<void>((resolve) => { finish = resolve })
    let stored: Readonly<Record<string, boolean>> = { execute: false, queue: false }
    const update = vi.fn(async (_id: string, changes: Readonly<Record<string, boolean>>) => {
      await held
      stored = { ...stored, ...changes }
      return stored
    })
    const { root } = mount(async () => [agent({ categories: { edit: true, execute: false, queue: false } }), agent({ principalId: 'agent-two' })], update)
    await flush()
    const rows = root.querySelectorAll('[data-testid="agent-permissions-row"]')
    const execute = rows[0]!.querySelector<HTMLButtonElement>('[data-category="execute"]')!
    execute.click()
    await flush()
    expect(update).toHaveBeenCalledWith('agent-one', { execute: true })
    expect([...root.querySelectorAll<HTMLButtonElement>('[data-testid="agent-permission-toggle"]')].every((control) => !control.disabled)).toBe(true)
    expect([...rows[1]!.querySelectorAll<HTMLButtonElement>('[data-testid="agent-permission-toggle"]')].every((control) => !control.disabled)).toBe(true)
    root.querySelector<HTMLButtonElement>('[data-category="execute"]')!.click()
    root.querySelector<HTMLButtonElement>('[data-category="queue"]')!.click()
    finish()
    await vi.waitFor(() => expect(stored).toEqual({ execute: false, queue: true }))

    const updatedRows = root.querySelectorAll('[data-testid="agent-permissions-row"]')
    expect(updatedRows[0]!.querySelector('[data-category="edit"]')).toBeNull()
    expect(updatedRows[0]!.querySelector('[data-category="execute"]')?.getAttribute('aria-checked')).toBe('false')
    expect(updatedRows[0]!.querySelector('[data-category="queue"]')?.getAttribute('aria-checked')).toBe('true')
    expect(updatedRows[1]!.querySelector('[data-category="edit"]')).not.toBeNull()
  })

  it('keeps old values and shows a row error when the PUT fails', async () => {
    let release!: () => void
    const held = new Promise<void>((resolve) => { release = resolve })
    let stored = agent().categories
    let refuseExecution = true
    const update = vi.fn(async (_id: string, changes: Readonly<Record<string, boolean>>) => {
      await held
      if (changes.execute === true && refuseExecution) throw new RequestFailure('PUT', '/api/principals/agent-one/permissions', 503)
      stored = { ...stored, ...changes }
      return stored
    })
    const { root } = mount(async () => [agent()], update)
    await flush()
    root.querySelector<HTMLButtonElement>('[data-category="execute"]')!.click()
    root.querySelector<HTMLButtonElement>('[data-category="edit"]')!.click()
    release()
    await vi.waitFor(() => expect(stored.edit).toBe(false))
    await flush()

    expect(root.querySelector('[data-category="execute"]')?.getAttribute('aria-checked')).toBe('false')
    expect(stored.edit).toBe(false)
    expect(root.querySelector<HTMLButtonElement>('[data-category="execute"]')?.disabled).toBe(false)
    expect(root.querySelector('[data-testid="agent-permissions-error"]')?.textContent).toBe('Permissions could not be saved. The engine reported an error.')
    refuseExecution = false
    root.querySelector<HTMLButtonElement>('[data-category="execute"]')!.click()
    await vi.waitFor(() => expect(stored.execute).toBe(true))
    expect(root.querySelector('[data-testid="agent-permissions-error"]')).toBeNull()
  })
})
