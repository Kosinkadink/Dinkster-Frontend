import { createEffect, createSignal, onCleanup, Show, untrack } from 'solid-js'
import X from 'lucide-solid/icons/x'
import LogIn from 'lucide-solid/icons/log-in'
import LogOut from 'lucide-solid/icons/log-out'
import RotateCw from 'lucide-solid/icons/rotate-cw'
import KeyRound from 'lucide-solid/icons/key-round'
import Save from 'lucide-solid/icons/save'
import type { DinksterConnection, ModelProviderSignIn, ModelProviderStatus } from '@dinkster/client'
import { PageLoadError, ProductButton, ProductConfirmation, ProductField, ProductLink, ProductNotice, ProductPanelMessage, ProductTextButton, ProductTextInput } from '@dinkster/ui'
import { useAppMessage } from './locale.js'
import { pageLoadFailure } from './request-failure.js'

export type ModelProviderConnection = Pick<DinksterConnection, 'fetchModelProvider' | 'saveModelProviderToken' |
  'forgetModelProvider' | 'startModelProviderSignIn' | 'pollModelProviderSignIn' | 'cancelModelProviderSignIn'>

export function ModelProvider(props: { readonly connection: ModelProviderConnection; readonly backendUrl?: string; readonly onChanged?: () => void }) {
  const message = useAppMessage()
  const [status, setStatus] = createSignal<ModelProviderStatus>()
  const [flow, setFlow] = createSignal<ModelProviderSignIn>()
  const [busy, setBusy] = createSignal(false)
  const [fallback, setFallback] = createSignal(false)
  const [token, setToken] = createSignal('')
  const [forgetting, setForgetting] = createSignal(false)
  const [error, setError] = createSignal(false)
  const [loadError, setLoadError] = createSignal<PageLoadError>()
  let generation = 0
  let timer: ReturnType<typeof setTimeout> | undefined
  let active: ModelProviderSignIn | undefined
  let connection: ModelProviderConnection
  const stop = () => {
    clearTimeout(timer)
    const previous = active
    active = undefined
    setFlow(undefined)
    if (previous) void connection.cancelModelProviderSignIn(previous.flowId).catch(() => undefined)
  }
  const poll = (current: ModelProviderSignIn, owner: number, interval: number) => {
    timer = setTimeout(async () => {
      if (owner !== generation || active !== current) return
      try {
        const result = await connection.pollModelProviderSignIn(current.flowId)
        if (owner !== generation || active !== current) return
        if (result.status === 'pending') { poll(current, owner, result.interval ?? interval); return }
        const next = await connection.fetchModelProvider()
        if (owner !== generation || active !== current) return
        active = undefined
        setFlow(undefined)
        setStatus(next)
        setLoadError(undefined)
        props.onChanged?.()
      } catch {
        if (owner === generation && active === current) { stop(); setError(true) }
      }
    }, interval * 1000)
  }
  createEffect(() => {
    const next = props.connection
    const backend = props.backendUrl
    void backend
    generation++
    const owner = generation
    connection = next
    setStatus(undefined); setToken(''); setFlow(undefined); setBusy(true); setError(false); setFallback(false); setForgetting(false)
    setLoadError(undefined)
    untrack(() => { void next.fetchModelProvider().then((value) => { if (owner === generation) setStatus(value) }).catch((cause: unknown) => { if (owner === generation) setLoadError(pageLoadFailure(cause, message('request.settingsLoadFailed'))) }).finally(() => { if (owner === generation) setBusy(false) }) })
    onCleanup(() => { generation++; stop(); setToken('') })
  })
  const perform = async (action: () => Promise<ModelProviderStatus>, reading = false) => {
    if (busy() || active) return
    const owner = generation
    setBusy(true); setError(false)
    if (reading) setLoadError(undefined)
    try {
      const value = await action()
      if (owner !== generation) return
      setLoadError(undefined)
      setStatus(value); setForgetting(false); setFallback(false); props.onChanged?.()
    } catch (cause) {
      if (owner === generation) {
        if (reading) setLoadError(pageLoadFailure(cause, message('request.settingsLoadFailed')))
        else setError(true)
      }
    }
    finally { if (owner === generation) setBusy(false) }
  }
  const refresh = () => { void perform(() => connection.fetchModelProvider(), true) }
  const signIn = async () => {
    if (busy() || active) return
    const owner = generation
    const target = connection
    setBusy(true); setError(false); setToken('')
    const url = new URL(props.backendUrl || '/', window.location.href)
    const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) && ['localhost', '127.0.0.1', '[::1]'].includes(window.location.hostname)
    try {
      const next = await target.startModelProviderSignIn(local ? 'pkce' : 'device')
      if (owner !== generation) { void target.cancelModelProviderSignIn(next.flowId).catch(() => undefined); return }
      active = next; setFlow(next)
      poll(next, owner, next.method === 'device' ? next.interval : 2)
    } catch { if (owner === generation) setError(true) }
    finally { if (owner === generation) setBusy(false) }
  }
  const cancel = async () => {
    const current = active
    if (!current || busy()) return
    const owner = generation
    setBusy(true)
    try {
      await connection.cancelModelProviderSignIn(current.flowId)
      if (owner !== generation || active !== current) return
      clearTimeout(timer); active = undefined; setFlow(undefined)
    } catch { if (owner === generation) setError(true) }
    finally { if (owner === generation) setBusy(false) }
  }
  const save = () => {
    const value = token()
    setToken('')
    void perform(() => connection.saveModelProviderToken(value))
  }
  return <section class="dinkster-stack dinkster-model-provider" data-testid="model-provider">
    <h4 class="dinkster-heading">{message('modelProvider.title')}</h4>
    <Show when={loadError()} keyed>{(failure) => <ProductPanelMessage tone="error" message={failure.message}
      action={failure.retryable ? <ProductTextButton label={message('common.tryAgain')} disabled={busy()} onClick={refresh} /> : undefined} />}</Show>
    <Show when={error()}><ProductNotice tone="error" dismissLabel={message('modelProvider.dismiss')} onDismiss={() => setError(false)}>{message('modelProvider.error')}</ProductNotice></Show>
    <Show when={status() && !loadError()}><p class="dinkster-description" role="status">{message(status()?.expired ? 'modelProvider.expired' : status()?.configured ? 'modelProvider.connected' : 'modelProvider.disconnected')}</p></Show>
    <Show when={flow()}>{(current) => <>
      <ProductNotice tone="info">{message('modelProvider.pending')}</ProductNotice>
      <Show when={current().method === 'device'}><div class="dinkster-stack"><span class="dinkster-description">{message('modelProvider.code')}</span><code class="dinkster-mono">{current().method === 'device' ? (current() as Extract<ModelProviderSignIn, { method: 'device' }>).userCode : ''}</code></div></Show>
      <ProductLink href={current().method === 'pkce' ? (current() as Extract<ModelProviderSignIn, { method: 'pkce' }>).authorizationUrl : (current() as Extract<ModelProviderSignIn, { method: 'device' }>).verificationUri} target="_blank" rel="noopener noreferrer">{message('modelProvider.open')}</ProductLink>
      <ProductButton icon={X} disabled={busy()} onClick={() => void cancel()}>{message('modelProvider.cancel')}</ProductButton>
    </>}</Show>
    <Show when={!flow()}><div class="dinkster-actions">
      <ProductButton icon={LogIn} disabled={busy()} onClick={() => void signIn()}>{message('modelProvider.signIn')}</ProductButton>
      <ProductButton icon={RotateCw} disabled={busy()} onClick={refresh}>{message('modelProvider.refresh')}</ProductButton>
      <ProductButton icon={KeyRound} disabled={busy()} onClick={() => { setFallback(!fallback()); setToken(''); setForgetting(false) }}>{message('modelProvider.fallback')}</ProductButton>
      <Show when={status()?.configured || status()?.expired}><ProductButton icon={LogOut} disabled={busy()} onClick={() => { setForgetting(true); setFallback(false); setToken('') }}>{message('modelProvider.forget')}</ProductButton></Show>
    </div></Show>
    <Show when={fallback() && !flow()}><div class="dinkster-stack">
      <ProductField label={message('modelProvider.token')}>{(attributes) => <ProductTextInput id={attributes.id} type="password" autocomplete="off" value={token()} disabled={busy()} onInput={(event) => setToken(event.currentTarget.value)} />}</ProductField>
      <ProductButton icon={Save} fill="solid" disabled={busy() || !token().trim()} onClick={save}>{message('modelProvider.save')}</ProductButton>
    </div></Show>
    <Show when={forgetting()}><ProductConfirmation surface="inherit" consequence={message('modelProvider.forgetNotice')}
      actionIcon={LogOut} actionLabel={message('modelProvider.forget')} intent="remove" pending={busy()}
      onCancel={() => setForgetting(false)} onConfirm={() => void perform(() => connection.forgetModelProvider())} /></Show>
  </section>
}
