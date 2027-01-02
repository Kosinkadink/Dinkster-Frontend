import { Show, createEffect, createMemo, createSignal, onCleanup, type Accessor } from 'solid-js'
import { RequestFailure, type AccountStatus, type DinksterConnection } from '@dinkster/client'
import { CircleAlert, ExternalLink, LogIn, X } from 'lucide-solid'
import { copyText, ProductAccountMenu, ProductButton, ProductCopyButton, ProductDialog, ProductIcon, ProductLoading, ProductPanel, ProductRetryButton, ProductSignInControl } from '@dinkster/ui'
import { useAppMessage, type AppMessageKey } from './locale.js'
import { browserLocalHost } from './shell-route.js'
import type { AppFailure } from './request-failure.js'
import { desktopBridge } from './desktop-bridge.js'
import KeyRound from 'lucide-solid/icons/key-round'

type AccountConnection = { readonly api: { readonly identity: Pick<DinksterConnection['api']['identity'], 'account' | 'startAccountSignIn' | 'cancelAccountSignIn' | 'signOutAccount' | 'accountSignInCode'> } }

/** What the "Sign in" dialog of a machine sign-in shows; undefined while it is closed. */
export type MachineSignInState = 'starting' | 'failed' | 'waiting' | 'pendingElsewhere' | 'denied' | 'expired'

const ACCOUNT_POLL_MS = 2000

export function signInBlocked(status: AccountStatus | undefined): AppMessageKey | undefined {
  if (!status?.available || status.signInUnavailableReason === 'account-unavailable') return 'shell.account.unavailable'
  // A proxy can look local to the engine, but its loopback link would open on the viewer's computer.
  if (status.signInUnavailableReason === 'account-sign-in-requires-engine-machine' || !browserLocalHost(location.hostname))
    return 'shell.account.signInRequiresEngineMachine'
  if (!status.canStartSignIn) return 'shell.account.unavailable'
}

/** The engine's native account session, shared by every control that shows it. */
export interface AccountSession {
  /** Undefined until read; `available` is false while the engine has no account services. */
  readonly status: Accessor<AccountStatus | undefined>
  readonly pending: Accessor<boolean>
  /** The sign-in page of a pending sign-in this window started. */
  readonly canOpenSignInPage: Accessor<boolean>
  /** The "Sign in" dialog of a machine sign-in this window started. */
  readonly machineSignIn: Accessor<MachineSignInState | undefined>
  readonly startError: Accessor<AppFailure>
  /** The code the browser page may ask for, read only after the person asks for it. */
  readonly signInCode: Accessor<{ readonly code?: string; readonly failed?: true } | undefined>
  readonly nativeSignIn: Accessor<boolean>
  signIn(): void
  dismissSignIn(): void
  cancelSignIn(): void
  signOut(): void
  openSignInPage(): void
  requestSignInCode(): void
}

export function createAccountSession(connection: Accessor<AccountConnection>, baseUrl: string | Accessor<string>, useNativeSignIn: Accessor<boolean> = () => true): AccountSession {
  const [status, setStatus] = createSignal<AccountStatus>()
  const [reopen, setReopen] = createSignal<() => void>()
  const [dialogOpen, setDialogOpen] = createSignal(false)
  const [startState, setStartState] = createSignal<'starting' | 'failed'>()
  const [startError, setStartError] = createSignal<AppFailure>({ key: 'shell.account.startFailed', retryable: true })
  const [signInCode, setSignInCode] = createSignal<{ readonly code?: string; readonly failed?: true }>()
  let generation = 0
  let refreshing: object | undefined
  let changing = false
  let refreshNotified = false
  let notifications: BroadcastChannel | undefined
  const accept = (value: AccountStatus): void => {
    const previous = status()
    setStatus(value)
    if (previous !== undefined && (previous.signedIn !== value.signedIn ||
      previous.principalRevision !== value.principalRevision)) notifications?.postMessage(null)
  }
  const report = (error: unknown): void => {
    if (error instanceof DOMException && error.name === 'AbortError') return
    console.error('account request failed', error)
  }
  const request = <T extends AccountStatus,>(read: () => Promise<T>, accept: (value: T) => void): void => {
    const current = ++generation
    refreshing = undefined
    changing = true
    read().then((value) => {
      if (current === generation) accept(value)
    }, (error: unknown) => {
      if (current !== generation) return
      if (startState() === 'starting') {
        if (error instanceof RequestFailure) {
          if (error.code === 'account-sign-in-requires-engine-machine') setStartError({ key: 'shell.account.signInRequiresEngineMachine', retryable: false })
          else if (error.code === 'account-unavailable') setStartError({ key: 'shell.account.unavailable', retryable: false })
          else if (error.code === 'account-sign-in-owner-required') setStartError({ key: 'shell.account.otherBrowser', retryable: false })
        }
        setStartState('failed')
      }
      report(error)
    }).finally(() => {
      if (current === generation) {
        changing = false
        if (refreshNotified) {
          refreshNotified = false
          refresh()
        }
      }
    })
  }
  const refresh = (): void => {
    if (refreshing || changing) return
    const current = generation
    const reading = {}
    refreshing = reading
    connection().api.identity.account().then((value) => {
      if (current === generation) accept(value)
    }, (error: unknown) => { if (current === generation) report(error) }).finally(() => {
      if (refreshing === reading) refreshing = undefined
    })
  }
  createEffect(() => {
    const selected = connection()
    generation += 1
    changing = false
    refreshNotified = false
    setStatus(undefined)
    setStartState(undefined)
    setReopen(undefined)
    setDialogOpen(false)
    const channel = typeof globalThis.BroadcastChannel === 'function'
      ? new BroadcastChannel(`dinkster-account:${typeof baseUrl === 'function' ? baseUrl() : baseUrl}`) : undefined
    notifications = channel
    // Notifications carry no identity; only the engine's reply can change authority.
    channel?.addEventListener('message', () => {
      if (changing) refreshNotified = true
      else request(() => selected.api.identity.account(), accept)
    })
    request(() => selected.api.identity.account(), accept)
    onCleanup(() => {
      generation += 1
      notifications = undefined
      channel?.close()
    })
  })
  const pending = () => status()?.signIn === 'pending'
  createEffect(() => {
    if (!pending()) setReopen(undefined)
    if (!status()?.available || (!pending() && !status()?.signedIn)) return
    // Native expiry and sign-out in another window must retire this window's authority too.
    const timer = setInterval(refresh, pending() ? ACCOUNT_POLL_MS : 30_000)
    onCleanup(() => {
      clearInterval(timer)
    })
  })
  const machineSignIn = createMemo((): MachineSignInState | undefined => {
    if (startState()) return startState()
    const current = status()
    if (!dialogOpen() || current === undefined) return undefined
    if (current.signIn === 'pending') return current.machineSignIn ? 'waiting' : 'pendingElsewhere'
    if (current.signIn !== 'failed') return undefined
    return current.signInError === 'account-sign-in-denied' ? 'denied'
      : current.signInError === 'account-sign-in-expired' ? 'expired' : undefined
  })
  // Success, a generic failure, or a cancel elsewhere ends the dialog.
  createEffect(() => {
    if (status()?.signedIn && startState() === 'failed') setStartState(undefined)
    if (dialogOpen() && status() !== undefined && machineSignIn() === undefined) setDialogOpen(false)
  })
  createEffect(() => { if (machineSignIn() !== 'waiting') setSignInCode(undefined) })
  return {
    status,
    pending,
    canOpenSignInPage: () => reopen() !== undefined,
    machineSignIn,
    startError,
    signInCode,
    nativeSignIn: () => useNativeSignIn() && desktopBridge()?.openAccountSignIn !== undefined,
    signIn: function signIn() {
      if (changing || signInBlocked(status()) || status()?.signedIn) return
      const native = useNativeSignIn() ? desktopBridge()?.openAccountSignIn : undefined
      const identity = connection().api.identity
      let launchFailed = false
      setStartError({ key: native ? 'shell.account.desktopStartFailed' : 'shell.account.startFailed', retryable: true })
      setStartState('starting')
      request(async () => {
        if (native) {
          if (pending()) {
            // A machine's browser link works once. Retire its code and request first.
            const current = generation
            setSignInCode(undefined)
            const stopped = await identity.cancelAccountSignIn()
            if (current !== generation || stopped.signedIn || stopped.signIn !== 'idle') return { ...stopped, reopen: signIn }
          }
          // Even if the OS browser failed to launch, the pending request needs Cancel.
          await native().catch(() => { launchFailed = true })
          return { ...await identity.account(), reopen: signIn }
        }
        const started = await identity.startAccountSignIn()
        return { ...started, reopen: () => { window.open(started.authorizationUrl, '_blank', 'noopener') } }
      }, ({ reopen, ...started }) => {
        accept(started)
        const blocked = signInBlocked(started)
        if (blocked) setStartError({ key: blocked, retryable: false })
        setStartState(started.signIn === 'pending' || started.signedIn ? undefined : 'failed')
        if (started.signIn !== 'pending') return
        // Desktop can refuse before starting if another window has a pending browser request.
        if (launchFailed && !started.machineSignIn) {
          setDialogOpen(true)
          return
        }
        setReopen(() => reopen)
        setSignInCode(undefined)
        setDialogOpen(started.machineSignIn !== undefined)
        if (!native) reopen()
      })
    },
    dismissSignIn() {
      if (machineSignIn() === 'pendingElsewhere') setDialogOpen(false)
      else this.cancelSignIn()
    },
    cancelSignIn() {
      setDialogOpen(false)
      const failed = startState() === 'failed'
      setStartState(undefined)
      if (failed && !pending()) return
      request(() => connection().api.identity.cancelAccountSignIn(), accept)
    },
    signOut() { request(() => connection().api.identity.signOutAccount(), accept) },
    openSignInPage() {
      reopen()?.()
    },
    requestSignInCode() {
      const selected = connection()
      if (changing) return
      const current = generation
      setSignInCode(undefined)
      selected.api.identity.accountSignInCode().then((code) => {
        if (current === generation && machineSignIn() === 'waiting') setSignInCode({ code })
      }, () => {
        if (current === generation && machineSignIn() === 'waiting') setSignInCode({ failed: true })
      })
    },
  }
}

/** A machine sign-in code in groups of four, however the engine grouped it. */
const groupedCode = (code: string): string => code.replaceAll('-', '').match(/.{1,4}/g)!.join('-')

/**
 * The "Sign in" dialog while a machine sign-in waits for the browser. The
 * code is shown only after the person says the page asks for it, and goes to
 * the clipboard only through Copy. Closing leaves an unconfirmed browser request alone.
 */
export function MachineSignInDialog(props: { readonly session: AccountSession }) {
  const message = useAppMessage()
  return (
    <Show when={props.session.machineSignIn()}>{(state) => (
      <ProductDialog title={message('shell.account.signInTitle')} testId="machine-sign-in" onDismiss={() => props.session.dismissSignIn()}>
        <Show when={state() !== 'starting' && state() !== 'failed'} fallback={
          <Show when={state() === 'starting'} fallback={<p class="machine-sign-in-text" role="alert">{message(props.session.startError().key)}</p>}>
            <ProductLoading label={message('shell.account.signingIn')} />
          </Show>
        }>
        <Show when={state() === 'waiting'} fallback={
          <ProductPanel fill="quiet"><p class="machine-sign-in-text">{message(state() === 'pendingElsewhere' ? 'shell.account.pendingElsewhere'
            : state() === 'denied' ? 'shell.account.signInDenied' : 'shell.account.signInExpired')}</p></ProductPanel>
        }>
          <ProductPanel fill="quiet">
            <Show when={props.session.signInCode()?.code} fallback={<>
              <p class="machine-sign-in-text">{props.session.nativeSignIn() ? message('shell.account.finishInDesktopBrowser') : message('shell.account.finishInBrowser')}</p>
              <span><ProductButton density="panel" icon={KeyRound} onClick={() => props.session.requestSignInCode()}>{message('shell.account.pageAsksForCode')}</ProductButton></span>
              <Show when={props.session.signInCode()?.failed}>
                <p class="dinkster-field-error" role="alert"><ProductIcon icon={CircleAlert} />{message('shell.account.codeFailed')}</p>
              </Show>
            </>}>{(code) => <>
              <p class="machine-sign-in-text">{message('shell.account.typeCode')}</p>
              <span class="machine-sign-in-code">
                <output class="dinkster-mono">{groupedCode(code())}</output>
                <ProductCopyButton fill="outline" data-density="panel" label={message('shell.account.copyCode')} copy={() => copyText(code())} />
              </span>
            </>}</Show>
          </ProductPanel>
          <ProductPanel fill="quiet"><p class="machine-sign-in-text" data-quiet>{message('shell.account.trustsComputer', { name: props.session.status()?.machineSignIn?.computerName ?? '' })}</p></ProductPanel>
        </Show>
        </Show>
        <footer class="dinkster-dialog-actions">
          <Show when={state() === 'waiting' && props.session.canOpenSignInPage()}>
            <div class="dinkster-dialog-secondary-action">
              <ProductButton density="panel" icon={ExternalLink} onClick={() => props.session.openSignInPage()}>{props.session.nativeSignIn() ? message('shell.account.signInAgain') : message('shell.account.openPageAgain')}</ProductButton>
            </div>
          </Show>
          <div class="dinkster-dialog-primary-actions">
            <ProductButton icon={X} onClick={() => props.session.dismissSignIn()}>{message(state() === 'pendingElsewhere' ? 'common.close' : 'common.cancel')}</ProductButton>
            <Show when={state() === 'failed' && props.session.startError().retryable}>
              <ProductRetryButton onClick={() => props.session.signIn()} />
            </Show>
            <Show when={state() === 'denied' || state() === 'expired'}>
              <ProductButton icon={LogIn} fill="solid" onClick={() => props.session.signIn()}>{message('shell.account.signInAgain')}</ProductButton>
            </Show>
          </div>
        </footer>
      </ProductDialog>
    )}</Show>
  )
}

/**
 * The account control: sign in, signing in, or the signed-in account's menu.
 * Hidden while the engine has no account services or its status cannot be read.
 */
export function AccountControl(props: { readonly session: AccountSession; readonly rail?: boolean }) {
  const message = useAppMessage()
  const status = () => props.session.status()
  const unavailableReason = () => {
    const blocked = signInBlocked(status())
    return blocked ? message(blocked) : ''
  }
  return (
    <Show when={status()?.available}>
      <Show
        when={status()?.signedIn && !props.session.pending()}
        fallback={
          <ProductSignInControl
            pending={props.session.pending()}
            unavailableReason={unavailableReason()}
            rail={props.rail ?? false}
            onSignIn={() => props.session.signIn()}
            onCancel={() => props.session.cancelSignIn()}
            onOpenSignInPage={!props.session.nativeSignIn() && props.session.canOpenSignInPage() ? () => props.session.openSignInPage() : undefined}
          />
        }
      >
        <ProductAccountMenu
          name={status()?.profile?.displayName ?? null}
          email={status()?.profile?.email ?? null}
          rail={props.rail ?? false}
          onSignOut={() => props.session.signOut()}
        />
      </Show>
    </Show>
  )
}
