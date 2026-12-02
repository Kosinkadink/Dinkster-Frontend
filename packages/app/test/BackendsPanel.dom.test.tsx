// @vitest-environment happy-dom

import { render } from 'solid-js/web'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { parseSupervisorStatus, type ConnectionStatus } from '@dinkster/client'
import { registerCatalog, setLocale, type Signal } from '@dinkster/core'
import { AppState } from '../src/app-state.js'
import { BackendsPanel } from '../src/BackendsPanel.js'
import { ProblemsPanel } from '../src/ProblemsPanel.js'
import { createConnectionProfile } from '../src/connection-profiles.js'
import { useSignal } from '../src/solid-adapter.js'
import { prepareWorkflowApp } from './fixtures/workflow-app.js'

const disposers: (() => void)[] = []
const flush = async (): Promise<void> => { await Promise.resolve(); await Promise.resolve() }
const button = (root: Element, text: string) => [...root.querySelectorAll<HTMLButtonElement>('button')].find((row) => row.textContent === text)!

function mount(app = new AppState()) {
  const root = document.createElement('div')
  document.body.append(root)
  const unmount = render(() => <BackendsPanel app={app} onOpenStorage={() => {}} onOpenResources={() => {}} onOpenSettings={() => {}} />, root)
  disposers.push(() => { unmount(); app.dispose() })
  return { app, root }
}

afterEach(() => {
  for (const dispose of disposers.splice(0)) dispose()
  setLocale('en')
  document.body.replaceChildren()
  localStorage.clear()
  vi.restoreAllMocks()
})

describe('BackendsPanel', () => {
  it('localizes engine failure reasons, retains full diagnostics in Log and omits redundant state detail', () => {
    const { app, root } = mount()
    const backend = app.backends.get()[0]!
    const engine = () => [...root.querySelectorAll('dt')].find((label) => label.textContent === 'Engine')!.nextElementSibling!
    backend.supervisor.set({ protocol: 1, state: 'ready', detail: 'Engine healthy' })
    expect(engine().textContent).toBe('Ready')
    for (const state of ['starting', 'ready', 'stopped'] as const) {
      backend.supervisor.set({ protocol: 1, state, detail: state })
      expect(engine().textContent).toBe(state[0]!.toUpperCase() + state.slice(1))
    }
    for (const [state, detail] of [
      ['starting', 'Waiting for the engine endpoint'],
      ['ready', 'Connected through the local gateway'],
    ] as const) {
      backend.supervisor.set({ protocol: 1, state, detail })
      expect(engine().textContent).toContain(detail)
    }
    backend.supervisor.set({ protocol: 1, state: 'ready' })
    expect(engine().textContent).toBe('Ready')
    const detail = 'engine exited during startup (exit code 2)'
    for (const [code, wording] of [
      ['engine-exited-during-startup', 'Stopped while starting'],
      ['engine-exited', 'Stopped unexpectedly'],
      ['startup-timeout', 'Did not finish starting'],
      ['engine-unresponsive', 'Stopped answering'],
      ['startup-failed', 'Could not start'],
      ['future-reason', 'Could not start'],
    ]) {
      backend.supervisor.set(parseSupervisorStatus({ protocol: 1, state: 'failed', detail, reason: { code } }))
      expect(engine().textContent).toBe(`Failed${wording}`)
    }
    backend.supervisor.set({ protocol: 1, state: 'failed', detail: 'an exception with private paths' })
    expect(engine().textContent).toBe('FailedCould not start')
    expect(app.logs.get().filter((entry) => entry.message === detail)).toHaveLength(1)
    expect(app.logs.get().at(-1)).toMatchObject({ severity: 'error', message: 'an exception with private paths' })
    backend.supervisor.set({ protocol: 1, state: 'starting' })
    backend.supervisor.set({ protocol: 1, state: 'failed', detail })
    expect(app.logs.get().filter((entry) => entry.message === detail)).toHaveLength(2)
  })

  it('explains discovery failures for added and saved addresses and reveals their own Problems entry', async () => {
    createConnectionProfile('Studio', 'http://saved.test')
    const { app, root } = mount(prepareWorkflowApp(new AppState()))
    await app.createWorkflow()
    const problemRoot = document.createElement('div')
    document.body.append(problemRoot)
    disposers.push(render(() => {
      const diagnostics = useSignal(app.problems)
      return <ProblemsPanel app={app} diagnostics={diagnostics} compatSkips={() => []} />
    }, problemRoot))
    const saved = root.querySelector('[data-connection="http://saved.test"]')!
    saved.querySelector<HTMLButtonElement>('button[aria-controls]')!.click()
    const originalFetch = globalThis.fetch
    try {
      for (const [index, [status, suffix, details]] of ([
        [undefined, 'unanswered', false],
        [200, 'unrecognized', true],
        [401, 'access', false],
        [403, 'access', false],
        [404, 'unrecognized', true],
        [429, 'server', true],
        [500, 'server', true],
      ] as const).entries()) {
        globalThis.fetch = async (url) => {
          if (status === undefined) throw new TypeError('Failed to fetch')
          if (String(url).endsWith('/supervisor/status')) return Response.json({}, { status: 404 })
          return new Response(status === 200 ? '<html>Not an engine</html>' : '{}', {
            status, headers: { 'Content-Type': status === 200 ? 'text/html' : 'application/json' },
          })
        }
        const addSentence = suffix === 'unanswered' ? 'Nothing answered at this address.'
          : suffix === 'access' ? 'This address refused access.'
          : suffix === 'server' ? 'The server at this address reported an error.'
          : 'This address did not answer as a Dinkster engine.'
        const savedSentence = suffix === 'unanswered' ? 'Nothing answered at Studio.'
          : suffix === 'access' ? 'Studio refused access.'
          : suffix === 'server' ? 'The server at Studio reported an error.'
          : 'Studio did not answer as a Dinkster engine.'
        button(root, 'Add backend').click()
        const input = root.querySelector<HTMLInputElement>('[data-testid="backend-url-input"]')!
        const address = `http://added-${index}.test`
        input.value = address
        input.dispatchEvent(new InputEvent('input', { bubbles: true }))
        input.closest('form')!.requestSubmit()
        await vi.waitFor(() => expect(root.querySelector('#backend-add-error')?.textContent).toContain(addSentence))
        const action = root.querySelector<HTMLButtonElement>('#backend-add-error button')
        expect(action !== null).toBe(details)
        if (action) {
          action.click()
          await vi.waitFor(() => expect(document.activeElement?.textContent).toContain(address))
        }
        button(root, 'Cancel').click()
        saved.querySelector<HTMLButtonElement>('[data-testid="profile-connect"]')!.click()
        await vi.waitFor(() => expect(saved.querySelector('[role="alert"]')?.textContent).toContain(savedSentence))
        const savedAction = [...saved.querySelectorAll<HTMLButtonElement>('[role="alert"] button')].find((action) => action.textContent === 'Show in Problems')
        expect(savedAction !== undefined).toBe(details)
        if (savedAction) {
          savedAction.click()
          await vi.waitFor(() => expect(document.activeElement?.textContent).toContain('http://saved.test'))
        }
      }
    } finally { globalThis.fetch = originalFetch }
  })

  it('confirms running or queued engine work, cancels safely and restarts an idle engine immediately', async () => {
    const { app, root } = mount()
    const backend = app.backends.get()[0]!
    if (backend.protocol !== 'dinkster') throw new Error('Expected native backend')
    backend.supervisor.set({ protocol: 1, state: 'ready' })
    let queue = { running: ['another-browser-job'], queued: 0 }
    const workState = vi.spyOn(backend.connection, 'fetchMemoryStatus').mockImplementation(async () => ({
      devices: {}, queue: { ...queue, maxRunningJobs: 1, paused: false }, memoryGovernor: null, leases: null,
    }))
    const restart = vi.spyOn(app, 'restartEngine').mockResolvedValue(true)
    const pressRestart = () => root.querySelector<HTMLButtonElement>('[data-testid="backend-engine-restart"]')!.click()
    const confirmation = () => document.querySelector<HTMLDialogElement>('dialog')

    pressRestart()
    await flush()
    expect(confirmation()?.textContent).toContain('Restart the engine?')
    expect(confirmation()?.textContent).toContain('The running workflow stops and is not resumed.')
    expect([...confirmation()!.querySelectorAll('.dinkster-confirmation-actions button')].map((row) => row.textContent)).toEqual(['Cancel', 'Restart engine'])
    expect(restart).not.toHaveBeenCalled()
    button(confirmation()!, 'Cancel').click()
    expect(confirmation()).toBeNull()
    expect(restart).not.toHaveBeenCalled()

    queue = { running: [], queued: 2 }
    pressRestart()
    await flush()
    expect(confirmation()).not.toBeNull()
    expect(restart).not.toHaveBeenCalled()
    button(confirmation()!, 'Restart engine').click()
    await flush()
    expect(restart).toHaveBeenCalledExactlyOnceWith(backend)
    expect(confirmation()).toBeNull()

    queue = { running: [], queued: 0 }
    pressRestart()
    await flush()
    expect(restart).toHaveBeenCalledTimes(2)
    expect(confirmation()).toBeNull()

    await vi.waitFor(() => expect(root.querySelector<HTMLButtonElement>('[data-testid="backend-engine-restart"]')!.disabled).toBe(false))
    workState.mockRejectedValueOnce(new Error('Work state could not be read'))
    pressRestart()
    await vi.waitFor(() => expect(root.querySelector('[role="alert"]')?.textContent).toContain('The action could not be completed.'))
    expect(restart).toHaveBeenCalledTimes(2)

    backend.supervisor.set({ protocol: 1, state: 'stopped' })
    pressRestart()
    await flush()
    expect(restart).toHaveBeenCalledTimes(3)
    expect(confirmation()).toBeNull()
  })

  it('shows a compact server list, opens facts on demand and retries a failed node type read', async () => {
    const app = new AppState()
    const backend = app.addBackend('http://studio.test:8188', 'Studio', false, 'dinkster')!
    ;(backend.connection.status as Signal<ConnectionStatus>).set('connected')
    backend.schemaState.set({ status: 'error', reason: 'server', message: '502 Bad Gateway' })
    vi.spyOn(app, 'refreshBackendSchemas').mockImplementation(async () => {
      backend.schemaState.set({ status: 'ready' })
    })
    const { root } = mount(app)
    expect(root.querySelector('[data-testid="backends-panel"]')?.getAttribute('aria-label')).toBe('Backends')
    expect(root.querySelector('h2')).toBeNull()
    expect(root.textContent).not.toContain('Backend connections')
    const row = root.querySelector(`[data-connection="${backend.id}"]`)!
    const toggle = row.querySelector<HTMLButtonElement>('button[aria-controls]')!
    expect(toggle.textContent).toContain('Studio')
    expect(toggle.textContent).toContain('nodes not loaded')
    expect(toggle.getAttribute('aria-expanded')).toBe('false')
    toggle.click()
    expect(toggle.getAttribute('aria-expanded')).toBe('true')
    expect(row.textContent).toContain('http://studio.test:8188')
    expect(row.querySelector('[role="alert"]')?.textContent).toContain('The server at Studio reported an error.')
    expect(row.textContent).not.toContain('502 Bad Gateway')
    expect(button(row, 'Connect')).toBeUndefined()
    button(row, 'Try again').click()
    await flush()
    expect(row.textContent).not.toContain('502 Bad Gateway')
    expect(toggle.textContent).not.toContain('nodes not loaded')
    expect(root.querySelector('[data-connection="local"]')?.textContent).toContain('This computer')
  })

  it('uses the address host as the optional name hint and cancels without connecting', () => {
    const { app, root } = mount()
    const connect = vi.spyOn(app, 'addBackendByUrl')
    button(root, 'Add backend').click()
    const input = root.querySelector<HTMLInputElement>('[data-testid="backend-url-input"]')!
    input.value = 'https://render.test:9443/api'
    input.dispatchEvent(new InputEvent('input', { bubbles: true }))
    expect(root.querySelector<HTMLInputElement>('[data-testid="profile-name-input"]')?.placeholder).toBe('render.test:9443')
    button(root, 'Cancel').click()
    expect(root.querySelector('[data-testid="backend-url-input"]')).toBeNull()
    expect(connect).not.toHaveBeenCalled()
    expect(root.querySelectorAll('[data-testid="backend-row"]')).toHaveLength(1)
  })

  it('shows address errors under the field without connecting and keeps the add form open', async () => {
    const { app, root } = mount()
    const connect = vi.spyOn(app, 'addBackendByUrl')
    button(root, 'Add backend').click()
    const input = root.querySelector<HTMLInputElement>('[data-testid="backend-url-input"]')!
    const submit = root.querySelector<HTMLButtonElement>('[data-testid="backend-add"]')!
    expect(submit.disabled).toBe(false)
    submit.click()
    await flush()
    expect(root.querySelector('#backend-add-error')?.textContent).toBe('Enter an address.')
    expect(input.getAttribute('aria-describedby')).toBe('backend-add-error')
    expect(input.isConnected).toBe(true)
    expect(connect).not.toHaveBeenCalled()

    for (const value of ['   ', 'file:///invalid-server', 'https://name:password@render.test']) {
      input.value = value
      input.dispatchEvent(new InputEvent('input', { bubbles: true }))
      expect(root.querySelector('#backend-add-error')).toBeNull()
      submit.click()
      await flush()
      const error = root.querySelector('#backend-add-error')!
      expect(error.textContent).toBe(value.trim() ? 'Enter an address that starts with http:// or https://, with no user name or password in it.' : 'Enter an address.')
      expect(input.closest('.product-field')!.nextElementSibling).toBe(error)
      expect(input.isConnected).toBe(true)
      expect(connect).not.toHaveBeenCalled()
    }
  })

  it('keeps each server in one expandable row without folders and confirms removal of a non-default server', async () => {
    const { app, root } = mount()
    const label = 'A backend with a deliberately long descriptive name'
    const extra = app.addBackend('http://example.test/a/long/backend/path', label, false, 'dinkster')!
    ;(extra.connection.status as Signal<ConnectionStatus>).set('reconnecting')
    extra.schemaState.set({ status: 'error', message: 'catalog decode refused at node 418' })
    extra.supervisor.set({ protocol: 1, state: 'failed', detail: 'worker exited', engine: { exitCode: 2 } })

    expect(root.querySelectorAll('[data-testid="backend-row"]')).toHaveLength(2)
    const local = root.querySelector('[data-connection="local"]')!
    expect(local.querySelector('[aria-haspopup="menu"]')).toBeNull()
    expect(local.querySelector('[data-testid="connection-profiles"]')).toBeNull()
    const card = root.querySelector(`[data-connection="${extra.id}"]`)!
    const toggle = card.querySelector<HTMLButtonElement>('button[aria-controls]')!
    expect(toggle.textContent).toContain(label)
    expect(toggle.textContent).toContain('Reconnecting')
    expect(toggle.getAttribute('aria-expanded')).toBe('false')
    toggle.click()
    expect(card.querySelector('code.backend-address')?.textContent).toBe(extra.baseUrl)
    expect(root.querySelector('[data-testid="model-settings"]')).toBeNull()
    expect(root.querySelector('[data-testid="output-mount-settings"]')).toBeNull()
    expect(button(card, 'Storage')).toBeDefined()
    expect(button(card, 'Resources')).toBeDefined()
    expect(button(card, 'Settings')).toBeDefined()
    expect(root.querySelector('[data-testid="backend-url-input"]')).toBeNull()

    card.querySelector<HTMLButtonElement>('[aria-haspopup="menu"]')!.click()
    button(card, 'Remove backend').click()
    expect(app.backendFor(extra.id)).toBeDefined()
    button(card, 'Cancel').click()
    expect(app.backendFor(extra.id)).toBeDefined()
    card.querySelector<HTMLButtonElement>('[aria-haspopup="menu"]')!.click()
    button(card, 'Remove backend').click()
    button(card, 'Remove backend').click()
    await vi.waitFor(() => expect(app.backendFor(extra.id)).toBeUndefined())
  })

  it('keeps a pending removal visible without locking unrelated row disclosures', async () => {
    const { app, root } = mount()
    const backend = app.addBackend('https://studio.test', 'Studio', false, 'dinkster')!
    let release!: () => void
    const gate = new Promise<void>((resolve) => { release = resolve })
    const locks = Object.getOwnPropertyDescriptor(navigator, 'locks')
    Object.defineProperty(navigator, 'locks', { configurable: true, value: {
      request: async (_name: string, task: () => Promise<unknown>) => { await gate; return task() },
    } })
    try {
      const row = root.querySelector(`[data-connection="${backend.id}"]`)!
      row.querySelector<HTMLButtonElement>('[aria-haspopup="menu"]')!.click()
      button(row, 'Remove backend').click()
      button(row, 'Remove backend').click()
      await flush()
      const toggle = row.querySelector<HTMLButtonElement>('button[aria-controls]')!
      toggle.click()
      expect(toggle.getAttribute('aria-expanded')).toBe('true')
      expect(row.querySelector('.dinkster-confirmation')?.textContent).toContain('Remove "Studio"?')
      expect(button(row, 'Remove backend').getAttribute('aria-busy')).toBe('true')
      expect(app.backendFor(backend.id)).toBe(backend)
      const otherToggle = root.querySelector<HTMLButtonElement>('[data-connection="local"] button[aria-controls]')!
      expect(otherToggle.getAttribute('aria-expanded')).toBe('true')
      otherToggle.click()
      expect(otherToggle.getAttribute('aria-expanded')).toBe('false')
      otherToggle.click()
      expect(otherToggle.getAttribute('aria-expanded')).toBe('true')
    } finally {
      release()
      try { await vi.waitFor(() => expect(app.backendFor(backend.id)).toBeUndefined()) }
      finally {
        if (locks) Object.defineProperty(navigator, 'locks', locks)
        else Reflect.deleteProperty(navigator, 'locks')
      }
    }
  })

  it('relabels mounted chrome without translating server facts or resetting a pending restart', async () => {
    registerCatalog('de-DE', {
      'backendsPanel.action.restarting': '[RESTARTING]',
      'backendsPanel.action.restart': '[RESTART ENGINE]',
      'backendsPanel.connection.reconnecting': '[RECONNECTING]',
      'backendsPanel.engine.failure.start': '[COULD NOT START]',
      'backendsPanel.notice.schemaFailed': '[SCHEMA FAILED: {message}]',
      'backendsPanel.title': '[BACKEND CONNECTIONS]',
      'raw.engine.detail': '[TRANSLATED ENGINE DETAIL]',
      'Raw backend label': '[TRANSLATED BACKEND LABEL]',
    })
    const app = new AppState()
    const backend = app.addBackend('http://raw.example.test:9000/path', 'Raw backend label', false, 'dinkster')!
    ;(backend.connection.status as Signal<ConnectionStatus>).set('reconnecting')
    backend.schemaState.set({ status: 'error', message: 'raw.schema.failure' })
    backend.supervisor.set({ protocol: 1, state: 'failed', detail: 'raw.engine.detail', engine: { exitCode: 2 } })
    let finish!: () => void
    vi.spyOn(app, 'restartEngine').mockImplementation(() => new Promise((resolve) => { finish = () => resolve(true) }))
    const { root } = mount(app)
    button(root, 'Add backend').click()
    const input = root.querySelector<HTMLInputElement>('[data-testid="backend-url-input"]')!
    input.value = 'http://entered.example.test:7000/raw'
    input.dispatchEvent(new InputEvent('input', { bubbles: true }))
    const card = root.querySelector(`[data-connection="${backend.id}"]`)!
    card.querySelector<HTMLButtonElement>('button[aria-controls]')!.click()
    input.focus()
    const restart = card.querySelector<HTMLButtonElement>('[data-testid="backend-engine-restart"]')!
    restart.click()
    expect(restart.disabled).toBe(true)
    setLocale('de-DE')
    await flush()
    expect(root.querySelector(`[data-connection="${backend.id}"]`)).toBe(card)
    expect(document.activeElement).toBe(input)
    expect(input.value).toBe('http://entered.example.test:7000/raw')
    expect(card.textContent).toContain('[RECONNECTING]')
    expect(card.textContent).not.toContain('raw.schema.failure')
    expect(card.textContent).toContain('[COULD NOT START]')
    expect(card.textContent).not.toContain('raw.engine.detail')
    expect(app.logs.get().some((entry) => entry.message === 'raw.engine.detail')).toBe(true)
    expect(card.textContent).toContain('Raw backend label')
    expect(card.textContent).not.toContain('[TRANSLATED ENGINE DETAIL]')
    expect(card.textContent).not.toContain('[TRANSLATED BACKEND LABEL]')
    expect(restart.textContent).toBe('[RESTARTING]')
    finish()
    await flush()
    expect(restart.textContent).toBe('[RESTART ENGINE]')
  })

  it('disconnects without forgetting the server, then reconnects the same line', async () => {
    const { app, root } = mount()
    const backend = app.addBackend('https://studio.test', 'Studio', false, 'dinkster')!
    ;(backend.connection.status as Signal<ConnectionStatus>).set('connected')
    const row = root.querySelector('[data-connection="https://studio.test"]')!
    row.querySelector<HTMLButtonElement>('[aria-haspopup="menu"]')!.click()
    button(row, 'Disconnect').click()
    expect(row.getAttribute('data-status')).toBe('disconnected')
    expect(app.backendFor(backend.id)).toBe(backend)
    vi.spyOn(AppState.prototype, 'startBackend').mockResolvedValue(undefined)
    const restored = new AppState()
    expect(restored.backends.get().some((saved) => saved.baseUrl === backend.baseUrl)).toBe(true)
    restored.dispose()
    vi.spyOn(app, 'startBackend').mockImplementation(async () => { (backend.connection.status as Signal<ConnectionStatus>).set('connected') })
    row.querySelector<HTMLButtonElement>('button[aria-controls]')!.click()
    button(row, 'Try again').click()
    await flush()
    expect(row.getAttribute('data-status')).toBe('connected')
    expect(root.querySelector('[data-connection="https://studio.test"]')).toBe(row)
  })

  it('opens the address form explicitly, reports discovery and refuses duplicate addresses', async () => {
    const { app, root } = mount()
    let finish!: () => void
    const discover = vi.spyOn(app, 'addBackendByUrl').mockImplementation(() => new Promise((resolve) => { finish = () => resolve(undefined) }))
    expect(root.querySelector('[data-testid="backend-url-input"]')).toBeNull()
    button(root, 'Add backend').click()
    const input = root.querySelector<HTMLInputElement>('[data-testid="backend-url-input"]')!
    const enter = (value: string) => { input.value = value; input.dispatchEvent(new InputEvent('input', { bubbles: true })) }
    enter('/')
    input.closest('form')!.requestSubmit()
    expect(root.querySelector('[role="alert"]')?.textContent).toBe('This is the same backend as Local.')
    expect(discover).not.toHaveBeenCalled()
    enter('http://new.test:9000')
    input.closest('form')!.requestSubmit()
    expect(root.querySelector('[data-testid="backend-add"]')?.getAttribute('aria-disabled')).toBe('true')
    input.closest('form')!.requestSubmit()
    expect(discover).toHaveBeenCalledTimes(1)
    expect(root.textContent).toContain('Connecting...')
    finish()
    await flush()
    expect(root.textContent).toContain('could not be added')
    discover.mockImplementationOnce(async () => app.addBackend('http://new.test:9000', 'New', false, 'dinkster'))
    enter('http://new.test:9000')
    input.closest('form')!.requestSubmit()
    await flush()
    expect(root.querySelector('[data-testid="backend-url-input"]')).toBeNull()
    button(root, 'Add backend').click()
    const next = root.querySelector<HTMLInputElement>('[data-testid="backend-url-input"]')!
    next.value = 'http://new.test:9000/'
    next.dispatchEvent(new InputEvent('input', { bubbles: true }))
    next.closest('form')!.requestSubmit()
    expect(root.querySelector('[role="alert"]')?.textContent).toBe('This is the same backend as New.')
    expect(discover).toHaveBeenCalledTimes(2)
  })
})
