import { render } from 'solid-js/web'
import { createSignal } from 'solid-js'
import { createSignal as createCoreSignal } from '@dinkster/core'
import { afterEach, expect, it, vi } from 'vitest'
import { ModelProvider, type ModelProviderConnection } from '../src/ModelProvider.js'
import { ModelSettings } from '../src/ModelSettings.js'

afterEach(() => { document.body.replaceChildren(); vi.useRealTimers() })

function fixture() {
  let configured = false
  const connection: ModelProviderConnection = { api: { models: { providerCredentials: async () => ({ provider: 'huggingface', configured }), saveProviderCredentials: async () => { configured = true; return { provider: 'huggingface', configured } }, clearProviderCredentials: async () => { configured = false; return { provider: 'huggingface', configured } }, startProviderSignIn: async () => ({ method: 'device', flowId: 'owned', verificationUri: 'https://huggingface.co/device', userCode: 'TEST-CODE', interval: 5, expiresIn: 60 }), pollProviderSignIn: async () => ({ status: 'pending', interval: 5 }), cancelProviderSignIn: async () => ({ status: 'cancelled' }) } } }
  const root = document.createElement('div'); document.body.append(root)
  const button = (label: string) => [...root.querySelectorAll<HTMLButtonElement>('button')].find((row) => row.textContent === label && !row.closest('[aria-hidden="true"]'))!
  return { connection, root, button }
}

it('masks and clears private input, confirms forgetting, and never starts a model job', async () => {
  const { connection, root, button } = fixture()
  let supplied = ''
  let finishStatus!: (value: Awaited<ReturnType<ModelProviderConnection['api']['models']["providerCredentials"]>>) => void
  connection.api.models.providerCredentials = () => new Promise((resolve) => { finishStatus = resolve })
  const save = connection.api.models.saveProviderCredentials
  connection.api.models.saveProviderCredentials = async (token) => { supplied = token; return save(token) }
  const settings = {
    settings: { version: 1 as const, locations: [], downloadLocation: null },
    locations: [], revision: 'first', project: 'default', changesAllowed: true,
    restartRequired: false, pendingRemovals: [],
  }
  const folders = { principalGeneration: createCoreSignal(0), fetchModelSettings: async () => settings, onMountsChanged: () => () => {}, api: { models: { saveSettings: async () => settings, projectLocation: async () => settings } } }
  const dispose = render(() => <ModelSettings connection={folders} providerConnection={connection} backendUrl="https://remote.example" />, root)
  try {
    await vi.waitFor(() => expect(root.textContent).toContain('Default download folder'))
    expect(root.querySelector('[data-testid="model-provider"]')).not.toBeNull()
    expect(button('Use an access token instead')).toBeUndefined()
    expect(root.querySelector('form')).toBeNull()
    finishStatus({ provider: 'huggingface', configured: false })
    await vi.waitFor(() => expect(button('Use an access token instead').disabled).toBe(false))
    const firstAnswer = root.textContent
    await Promise.resolve(); await Promise.resolve()
    expect(root.textContent).toBe(firstAnswer)
    button('Use an access token instead').click()
    const input = root.querySelector<HTMLInputElement>('input[type="password"]')!
    expect(input.type).toBe('password')
    input.value = 'synthetic-private-canary'; input.dispatchEvent(new Event('input', { bubbles: true }))
    button('Save token').click()
    expect(input.value).toBe('')
    await vi.waitFor(() => expect(root.textContent).toContain('Signed in on this engine.'))
    expect(supplied).toBe('synthetic-private-canary')
    expect(root.innerHTML).not.toContain(supplied)
    button('Forget sign-in').click()
    expect(root.textContent).toContain('Downloads that use this sign-in stop, and models waiting for your approval must be approved again. Files already on disk stay.')
    button('Cancel').click()
    expect(root.textContent).toContain('Signed in on this engine.')
    button('Forget sign-in').click()
    ;[...root.querySelectorAll<HTMLButtonElement>('button')].reverse().find((row) => row.textContent === 'Forget sign-in')!.click()
    await vi.waitFor(() => expect(root.textContent).toContain('Not signed in on this engine.'))
  } finally { dispose() }
})

it('can forget expired credentials without replacing them', async () => {
  const { connection, root, button } = fixture()
  let expired = true
  let readFailed = false
  connection.api.models.providerCredentials = async () => {
    if (readFailed) throw new Error('Sign-in cannot be checked')
    return { provider: 'huggingface', configured: false, expired }
  }
  connection.api.models.clearProviderCredentials = async () => { expired = false; return { provider: 'huggingface', configured: false } }
  const dispose = render(() => <ModelProvider connection={connection} />, root)
  try {
    await vi.waitFor(() => expect(root.querySelector('[role="status"]')?.textContent).toContain('Sign-in expired.'))
    readFailed = true
    button('Check sign-in status').click()
    const visibleProblem = () => [...root.querySelectorAll('[role="alert"]')].find((row) => !row.closest('[aria-hidden="true"]'))
    await vi.waitFor(() => expect(visibleProblem()?.textContent).toBe('Could not check sign-in.'))
    expect(button('Retry')).toBeUndefined()
    expect(root.querySelector('[role="status"]')?.textContent).toContain('Sign-in expired.')
    readFailed = false
    button('Check sign-in status').click()
    await vi.waitFor(() => expect(visibleProblem()).toBeUndefined())
    await vi.waitFor(() => expect(button('Forget sign-in').disabled).toBe(false))
    button('Forget sign-in').click()
    ;[...root.querySelectorAll<HTMLButtonElement>('button')].reverse().find((row) => row.textContent === 'Forget sign-in')!.click()
    await vi.waitFor(() => expect(root.textContent).toContain('Not signed in on this engine.'))
    expect(expired).toBe(false)
  } finally { dispose() }
})

it('uses a device code remotely and cancels its owned flow without acquiring a model', async () => {
  const { connection, root, button } = fixture()
  const start = vi.fn(connection.api.models.startProviderSignIn)
  const cancel = vi.fn(connection.api.models.cancelProviderSignIn)
  connection.api.models.startProviderSignIn = start; connection.api.models.cancelProviderSignIn = cancel
  const dispose = render(() => <ModelProvider connection={connection} backendUrl="https://remote.example" />, root)
  try {
    await vi.waitFor(() => expect(button('Sign in with Hugging Face').disabled).toBe(false))
    button('Sign in with Hugging Face').click()
    await vi.waitFor(() => expect(root.textContent).toContain('TEST-CODE'))
    expect(start).toHaveBeenCalledWith('device')
    expect(root.querySelector<HTMLAnchorElement>('a')!.href).toBe('https://huggingface.co/device')
    button('Cancel').click()
    await vi.waitFor(() => expect(root.textContent).not.toContain('TEST-CODE'))
    expect(cancel).toHaveBeenCalledWith('owned')
  } finally { dispose() }
})

it('disposes a late flow through its original engine after switching connections', async () => {
  const { connection, root, button } = fixture()
  let finish!: (flow: Awaited<ReturnType<ModelProviderConnection['api']['models']["startProviderSignIn"]>>) => void
  connection.api.models.startProviderSignIn = () => new Promise((resolve) => { finish = resolve })
  const cancelled = vi.fn(connection.api.models.cancelProviderSignIn)
  connection.api.models.cancelProviderSignIn = cancelled
  const [current, setCurrent] = createSignal(connection)
  const dispose = render(() => <ModelProvider connection={current()} backendUrl="https://remote.example" />, root)
  try {
    await vi.waitFor(() => expect(button('Sign in with Hugging Face').disabled).toBe(false))
    button('Sign in with Hugging Face').click()
    setCurrent(fixture().connection)
    finish({ method: 'device', flowId: 'old-engine', verificationUri: 'https://huggingface.co/device', userCode: 'OLD-CODE', interval: 5, expiresIn: 60 })
    await vi.waitFor(() => expect(cancelled).toHaveBeenCalledWith('old-engine'))
    expect(root.textContent).not.toContain('OLD-CODE')
  } finally { dispose() }
})
