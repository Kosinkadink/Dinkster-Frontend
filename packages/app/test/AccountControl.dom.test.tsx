// @vitest-environment happy-dom

import { BroadcastChannel } from 'node:worker_threads'
import { render } from 'solid-js/web'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { RequestFailure, type AccountStatus } from '@dinkster/client'
import { AccountControl, createAccountSession, MachineSignInDialog } from '../src/AccountControl.js'

const signedOut: AccountStatus = {
  available: true, canStartSignIn: true, signInUnavailableReason: null,
  signedIn: false, profile: null, signIn: 'idle',
}

function mount(initial: AccountStatus, baseUrl = 'http://engine.test', machine = false, rail = false) {
  let current = initial
  const connection = {
    accountStatus: vi.fn(async () => current),
    startAccountSignIn: vi.fn(async () => {
      const { signInError: _error, ...rest } = current
      current = { ...rest, signIn: 'pending' as const, ...(machine ? { machineSignIn: { computerName: 'studio-pc' } } : {}) }
      return { ...current, authorizationUrl: machine ? 'http://127.0.0.1:43123/start' : 'https://identity.example.test/authorize?state=1' }
    }),
    accountSignInCode: vi.fn(async () => 'KQ7M-2XPD'),
    cancelAccountSignIn: vi.fn(async () => (current = { ...current, signIn: 'idle' })),
    signOutAccount: vi.fn(async () => (current = signedOut)),
  }
  const root = document.createElement('div')
  document.body.append(root)
  const dispose = render(() => {
    const client = { api: { identity: { ...connection, account: connection.accountStatus } } }
    const session = createAccountSession(() => client, baseUrl)
    return <><AccountControl session={session} rail={rail} /><MachineSignInDialog session={session} /></>
  }, root)
  return {
    root, connection, dispose,
    become(next: AccountStatus) { current = next },
  }
}

const settle = () => vi.advanceTimersByTimeAsync(0)

describe('account control', () => {
  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
    document.body.replaceChildren()
  })

  it('is hidden when the engine has no account services', async () => {
    vi.useFakeTimers()
    const view = mount({ ...signedOut, available: false, canStartSignIn: false, signInUnavailableReason: 'account-unavailable' })
    await settle()
    expect(view.root.querySelector('button')).toBeNull()
    view.dispose()
  })

  it('starts sign-in, opens the sign-in page, and shows the account once the session exists', async () => {
    vi.useFakeTimers()
    const open = vi.spyOn(window, 'open').mockReturnValue(null)
    const view = mount(signedOut)
    await settle()
    const circle = view.root.querySelector<HTMLButtonElement>('button[aria-label="Sign in"]')!
    circle.click()
    await settle()
    expect(open).toHaveBeenCalledWith('https://identity.example.test/authorize?state=1', '_blank', 'noopener')
    expect(view.root.querySelector('button[aria-label="Signing in"]')).not.toBeNull()

    view.become({ ...signedOut, signedIn: true, profile: { displayName: 'Alex Rivers', email: 'alex@example.test' } })
    await vi.advanceTimersByTimeAsync(2000)
    const account = view.root.querySelector<HTMLButtonElement>('button[aria-label="Account menu: Alex Rivers"]')
    expect(account).not.toBeNull()

    account!.click()
    await settle()
    document.querySelector<HTMLButtonElement>('[role="menuitem"]')!.click()
    await settle()
    expect(view.connection.signOutAccount).toHaveBeenCalledOnce()
    expect(view.root.querySelector('button[aria-label="Sign in"]')).not.toBeNull()
    view.dispose()
  })

  it('does not start Desktop sign-in until the rail menu action is selected', async () => {
    vi.useFakeTimers()
    const view = mount(signedOut, '', true, true)
    const native = vi.fn(async () => view.become({ ...signedOut, signIn: 'pending', machineSignIn: { computerName: 'desktop' } }))
    vi.stubGlobal('dinksterDesktop', { locale: vi.fn(), info: vi.fn(), openAccountSignIn: native })
    await settle()
    view.root.querySelector<HTMLButtonElement>('button[aria-label="Account menu"]')!.click()
    await settle()
    expect(native).not.toHaveBeenCalled()
    expect(document.querySelector('dialog')).toBeNull()
    const action = document.querySelector<HTMLButtonElement>('[role="menuitem"]')!
    expect(action.textContent).toBe('Sign in')
    action.click()
    await settle()
    expect(native).toHaveBeenCalledOnce()
    expect(view.connection.startAccountSignIn).not.toHaveBeenCalled()
    expect(document.querySelector('dialog')?.textContent).toContain('Finish signing in to Dinkster')
    view.dispose()
  })

  it('does not offer a loopback link through a remote Home proxy that reports local access', async () => {
    vi.useFakeTimers()
    vi.stubGlobal('location', new URL('https://home.example.test/'))
    const view = mount(signedOut, '', false, true)
    await settle()
    view.root.querySelector<HTMLButtonElement>('button[aria-label="Account menu"]')!.click()
    await settle()
    expect(document.querySelector('[role="menu"]')?.textContent).toContain('Sign in from the computer that runs Dinkster.')
    expect(document.querySelector('[role="menuitem"]')).toBeNull()
    expect(view.connection.startAccountSignIn).not.toHaveBeenCalled()
    view.dispose()
  })

  it('explains a late owner refusal without retrying or exposing the response', async () => {
    vi.useFakeTimers()
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const view = mount(signedOut)
    await settle()
    view.connection.startAccountSignIn.mockRejectedValueOnce(new RequestFailure('POST', '', 403, 'private', undefined, 'account-sign-in-owner-required'))
    view.root.querySelector<HTMLButtonElement>('button[aria-label="Sign in"]')!.click()
    await settle()
    expect(document.querySelector('dialog')?.textContent).toContain('in the browser where you started it')
    expect(document.querySelector('dialog')?.textContent).not.toMatch(/private|Retry/)
    view.dispose()
  })

  it('shows a stalled sign-in, retries failure and ignores a cancelled late link', async () => {
    vi.useFakeTimers()
    const open = vi.spyOn(window, 'open').mockReturnValue(null)
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const view = mount(signedOut)
    await settle()
    let release!: (value: Awaited<ReturnType<typeof view.connection.startAccountSignIn>>) => void
    view.connection.startAccountSignIn.mockRejectedValueOnce(new Error('private detail'))
      .mockImplementationOnce(() => new Promise((resolve) => { release = resolve }))
    view.root.querySelector<HTMLButtonElement>('button[aria-label="Sign in"]')!.click()
    await settle()
    expect(document.querySelector('dialog')?.textContent).toContain('Could not start sign-in')
    const action = (name: string) => [...document.querySelectorAll('dialog button')].find((button) => button.textContent === name) as HTMLButtonElement
    action('Retry').click()
    await vi.advanceTimersByTimeAsync(4100)
    expect(document.querySelector('dialog')?.textContent).toContain('Signing in... 0:04')
    action('Cancel').click()
    release({ ...signedOut, signIn: 'pending', authorizationUrl: 'https://identity.example.test/late' })
    await settle()
    expect(open).not.toHaveBeenCalled()
    expect(document.querySelector('dialog')).toBeNull()
    view.dispose()
  })

  it('keeps sign-out visible when an earlier account poll finishes late', async () => {
    vi.useFakeTimers()
    const signedIn: AccountStatus = { ...signedOut, signedIn: true,
      profile: { displayName: 'Alex Rivers', email: null } }
    const view = mount(signedIn)
    await settle()
    let release!: (value: AccountStatus) => void
    view.connection.accountStatus.mockImplementationOnce(() => new Promise((resolve) => { release = resolve }))
    await vi.advanceTimersByTimeAsync(30_000)
    view.root.querySelector<HTMLButtonElement>('button[aria-label="Account menu: Alex Rivers"]')!.click()
    await settle()
    document.querySelector<HTMLButtonElement>('[role="menuitem"]')!.click()
    await settle()
    expect(view.root.querySelector('button[aria-label="Sign in"]')).not.toBeNull()
    release(signedIn)
    await settle()
    expect(view.root.querySelector('button[aria-label="Sign in"]')).not.toBeNull()
    expect(view.root.querySelector('button[aria-label="Account menu: Alex Rivers"]')).toBeNull()
    view.dispose()
  })

  it('retires another window on sign-out without waiting for focus or its account poll', async () => {
    vi.stubGlobal('BroadcastChannel', BroadcastChannel)
    const signedIn: AccountStatus = { ...signedOut, signedIn: true,
      profile: { displayName: 'Alex Rivers', email: null } }
    const first = mount(signedIn)
    const second = mount(signedIn)
    const unrelated = mount(signedIn, 'http://another-engine.test')
    try {
      await vi.waitFor(() => expect(second.root.querySelector('button[aria-label="Account menu: Alex Rivers"]')).not.toBeNull())
      second.become(signedOut)
      unrelated.become(signedOut)
      first.root.querySelector<HTMLButtonElement>('button[aria-label="Account menu: Alex Rivers"]')!.click()
      await vi.waitFor(() => expect(document.querySelector('[role="menuitem"]')).not.toBeNull())
      document.querySelector<HTMLButtonElement>('[role="menuitem"]')!.click()
      await vi.waitFor(() => expect(second.root.querySelector('button[aria-label="Sign in"]')).not.toBeNull())
      expect(unrelated.root.querySelector('button[aria-label="Account menu: Alex Rivers"]')).not.toBeNull()
    } finally {
      first.dispose()
      second.dispose()
      unrelated.dispose()
    }
  })

  it('keeps today\'s waiting state when the engine has no machine sign-in', async () => {
    vi.useFakeTimers()
    vi.spyOn(window, 'open').mockReturnValue(null)
    const view = mount(signedOut)
    await settle()
    view.root.querySelector<HTMLButtonElement>('button[aria-label="Sign in"]')!.click()
    await settle()
    expect(view.root.querySelector('button[aria-label="Signing in"]')).not.toBeNull()
    expect(document.querySelector('[data-testid="machine-sign-in"]')).toBeNull()
    view.dispose()
  })

  it('does not cancel another window\'s pending sign-in on Desktop refusal and dismissal', async () => {
    vi.useFakeTimers()
    const view = mount(signedOut)
    const native = vi.fn(async () => {
      view.become({ ...signedOut, signIn: 'pending' })
      throw new Error('Already pending')
    })
    vi.stubGlobal('dinksterDesktop', { locale: vi.fn(), info: vi.fn(), openAccountSignIn: native })
    await settle()
    view.root.querySelector<HTMLButtonElement>('button[aria-label="Sign in"]')!.click()
    await settle()
    expect(document.querySelector('dialog')?.textContent).toContain('Sign-in is already in progress')
    expect(document.querySelector('dialog')?.textContent).not.toContain('Retry')
    document.querySelector<HTMLButtonElement>('dialog footer button')!.click()
    await settle()
    expect(native).toHaveBeenCalledOnce()
    expect(view.connection.cancelAccountSignIn).not.toHaveBeenCalled()
    expect(view.connection.startAccountSignIn).not.toHaveBeenCalled()
    expect(document.querySelector('dialog')).toBeNull()
    view.root.querySelector<HTMLButtonElement>('button[aria-label="Signing in"]')!.click()
    await settle()
    document.querySelector<HTMLButtonElement>('[role="menuitem"]')!.click()
    await settle()
    expect(view.connection.cancelAccountSignIn).toHaveBeenCalledOnce()
    view.dispose()
  })

  it('retires the pending Desktop request before starting again after launch refusal', async () => {
    vi.useFakeTimers()
    const open = vi.spyOn(window, 'open').mockReturnValue(null)
    const view = mount(signedOut)
    const native = vi.fn(async () => {
      view.become({ ...signedOut, signIn: 'pending', machineSignIn: { computerName: 'desktop' } })
      if (native.mock.calls.length === 1) throw new Error('Browser refused')
    })
    vi.stubGlobal('dinksterDesktop', { locale: vi.fn(), info: vi.fn(), openAccountSignIn: native })
    await settle()
    view.root.querySelector<HTMLButtonElement>('button[aria-label="Sign in"]')!.click()
    await settle()
    const buttons = [...document.querySelectorAll<HTMLButtonElement>('[data-testid="machine-sign-in"] button')]
    buttons.find(button => button.textContent === 'Sign in again')!.click()
    await settle()
    expect(native.mock.calls).toEqual([[], []])
    expect(view.connection.cancelAccountSignIn.mock.invocationCallOrder[0]).toBeLessThan(native.mock.invocationCallOrder[1]!)
    expect(open).not.toHaveBeenCalled()
    expect(view.connection.startAccountSignIn).not.toHaveBeenCalled()
    buttons.find(button => button.textContent === 'Cancel')!.click()
    await settle()
    expect(view.connection.cancelAccountSignIn).toHaveBeenCalledTimes(2)
    view.dispose()
  })

  it('shows a machine sign-in code only after the person says the page asks for it', async () => {
    vi.useFakeTimers()
    const open = vi.spyOn(window, 'open').mockReturnValue(null)
    const write = vi.fn(async () => {})
    vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText: write } })
    const view = mount(signedOut, 'http://engine.test', true)
    await settle()
    view.root.querySelector<HTMLButtonElement>('button[aria-label="Sign in"]')!.click()
    await settle()
    const dialog = () => document.querySelector<HTMLElement>('[data-testid="machine-sign-in"]')
    const button = (name: string) => [...dialog()!.querySelectorAll('button')].find((entry) => entry.textContent === name)
    expect(dialog()!.textContent).toContain('Finish signing in on the Dinkster page that opened in your browser.')
    expect(dialog()!.textContent).toContain('Signing in trusts this computer, studio-pc, with the secrets in your account.')
    await vi.advanceTimersByTimeAsync(6000)
    expect(view.connection.accountSignInCode).not.toHaveBeenCalled()
    expect(dialog()!.textContent).not.toContain('KQ7M')
    button('The page asks for a code')!.click()
    await settle()
    expect(view.connection.accountSignInCode).toHaveBeenCalledOnce()
    expect(dialog()!.textContent).toContain('Type this code on the Dinkster page that opened in your browser.')
    expect(dialog()!.querySelector('output')!.textContent).toBe('KQ7M-2XPD')
    expect(button('The page asks for a code')).toBeUndefined()
    expect(write).not.toHaveBeenCalled()
    button('Copy')!.click()
    expect(write).toHaveBeenCalledWith('KQ7M-2XPD')
    button('Open the page again')!.click()
    expect(open.mock.calls.map(([url]) => url)).toEqual(['http://127.0.0.1:43123/start', 'http://127.0.0.1:43123/start'])

    view.become({ ...signedOut, signedIn: true, profile: { displayName: 'Alex Rivers', email: null } })
    await vi.advanceTimersByTimeAsync(2000)
    expect(dialog()).toBeNull()
    expect(view.root.querySelector('button[aria-label="Account menu: Alex Rivers"]')).not.toBeNull()
    view.dispose()
  })

  it('says only that the code could not be got, under the action that tries again', async () => {
    vi.useFakeTimers()
    vi.spyOn(window, 'open').mockReturnValue(null)
    const view = mount(signedOut, 'http://engine.test', true)
    let answer!: (code: string) => void
    view.connection.accountSignInCode
      .mockRejectedValueOnce(Object.assign(new Error('upstream 502 from identity'), { status: 502 }))
      .mockImplementationOnce(() => new Promise<string>((resolve) => { answer = resolve }))
    await settle()
    view.root.querySelector<HTMLButtonElement>('button[aria-label="Sign in"]')!.click()
    await settle()
    const dialog = () => document.querySelector<HTMLElement>('[data-testid="machine-sign-in"]')!
    const action = () => [...dialog().querySelectorAll('button')].find((entry) => entry.textContent === 'The page asks for a code')
    const failure = () => dialog().querySelector('.dinkster-field-error')
    action()!.click()
    await settle()
    expect(failure()!.textContent).toBe('Could not get the code.')
    expect(failure()!.closest('.dinkster-panel')).toBe(action()!.closest('.dinkster-panel'))
    expect(dialog().textContent).not.toContain('502')
    action()!.click()
    await settle()
    expect(failure()).toBeNull()
    answer('KQ7M-2XPD')
    await settle()
    expect(dialog().querySelector('output')!.textContent).toBe('KQ7M-2XPD')
    expect(view.connection.accountSignInCode).toHaveBeenCalledTimes(2)
    view.dispose()
  })

  for (const close of ['Cancel', 'Close'] as const) {
    it(`ends a machine sign-in when the dialog is closed with ${close}`, async () => {
      vi.useFakeTimers()
      vi.spyOn(window, 'open').mockReturnValue(null)
      const view = mount(signedOut, 'http://engine.test', true)
      await settle()
      view.root.querySelector<HTMLButtonElement>('button[aria-label="Sign in"]')!.click()
      await settle()
      const dialog = document.querySelector<HTMLElement>('[data-testid="machine-sign-in"]')!
      const target = close === 'Cancel'
        ? [...dialog.querySelectorAll('button')].find((entry) => entry.textContent === 'Cancel')!
        : dialog.querySelector<HTMLButtonElement>('button[aria-label="Close"]')!
      target.click()
      await settle()
      expect(view.connection.cancelAccountSignIn).toHaveBeenCalledOnce()
      expect(document.querySelector('[data-testid="machine-sign-in"]')).toBeNull()
      view.dispose()
    })
  }

  for (const [error, text] of [
    ['account-sign-in-denied', 'Sign-in was not allowed in the browser.'],
    ['account-sign-in-expired', 'Sign-in was not finished in time.'],
  ] as const) {
    it(`keeps the dialog after ${error} and offers Sign in again`, async () => {
      vi.useFakeTimers()
      vi.spyOn(window, 'open').mockReturnValue(null)
      const view = mount(signedOut, 'http://engine.test', true)
      await settle()
      view.root.querySelector<HTMLButtonElement>('button[aria-label="Sign in"]')!.click()
      await settle()
      view.become({ ...signedOut, signIn: 'failed', signInError: error })
      await vi.advanceTimersByTimeAsync(2000)
      const dialog = () => document.querySelector<HTMLElement>('[data-testid="machine-sign-in"]')
      expect(dialog()!.textContent).toContain(text)
      expect([...dialog()!.querySelectorAll('button')].map((entry) => entry.textContent).filter((label) => label !== '')).toEqual(['Cancel', 'Sign in again'])
      ;[...dialog()!.querySelectorAll('button')].find((entry) => entry.textContent === 'Sign in again')!.click()
      await settle()
      expect(view.connection.startAccountSignIn).toHaveBeenCalledTimes(2)
      expect(dialog()!.textContent).toContain('Finish signing in on the Dinkster page that opened in your browser.')
      view.dispose()
    })
  }

  it('closes the machine sign-in dialog on a generic failure', async () => {
    vi.useFakeTimers()
    vi.spyOn(window, 'open').mockReturnValue(null)
    const view = mount(signedOut, 'http://engine.test', true)
    await settle()
    view.root.querySelector<HTMLButtonElement>('button[aria-label="Sign in"]')!.click()
    await settle()
    view.become({ ...signedOut, signIn: 'failed', signInError: 'account-sign-in-failed' })
    await vi.advanceTimersByTimeAsync(2000)
    expect(document.querySelector('[data-testid="machine-sign-in"]')).toBeNull()
    expect(view.root.querySelector('button[aria-label="Sign in"]')).not.toBeNull()
    view.dispose()
  })

  it('explains that sign-in starts on the engine machine instead of starting it', async () => {
    vi.useFakeTimers()
    const view = mount({ ...signedOut, canStartSignIn: false, signInUnavailableReason: 'account-sign-in-requires-engine-machine' })
    await settle()
    view.root.querySelector<HTMLButtonElement>('button[aria-label="Sign in"]')!.click()
    await settle()
    expect(view.connection.startAccountSignIn).not.toHaveBeenCalled()
    expect(document.querySelector('[role="menu"]')?.textContent).toContain('Sign in from the computer that runs Dinkster.')
    view.dispose()
  })
})
